//! A draft of Iris in the trash (docs/specs/2026-12-27-delete-a-draft.md,
//! sections 1 and 2). A delete is the verb `trash` on the message of the draft.

use std::collections::HashSet;

use rusqlite::Connection;

use crate::Result;

/// The reason of a change or a send of a draft in the trash.
pub const IN_TRASH: &str = "The draft is in the trash.";

/// True in SQL if the header row `h` has the `Message-ID` of the draft row
/// `d`. One of them can have the angle brackets and the other one not.
pub const SAME_ID: &str =
    "lower(trim(h.message_id_hdr, ' <>')) = lower(trim(d.message_id_hdr, ' <>'))";

/// True in SQL if the action row `a` is a delete of one mail and nothing else:
/// the only action of its changeset, with one message. To take back such a
/// changeset touches no other mail.
pub const ONLY_ONE: &str = "NOT EXISTS (SELECT 1 FROM changeset_action o
       WHERE o.changeset_id = a.changeset_id AND o.id <> a.id)
     AND (SELECT count(*) FROM action_message o WHERE o.action_id = a.id) = 1";

/// The message of a draft in the mirror.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DraftMessage {
    /// The row ID of the message.
    pub message: i64,
    /// It has the label `TRASH`.
    pub trashed: bool,
}

/// The message of the draft `draft` (a row ID): the live message of its
/// account with its `Message-ID`, from the address of the account, and with
/// the label `DRAFT` and not `TRASH`, or else with `TRASH`. `None` if there is
/// none, or if two or more match: Iris then does not know the message.
///
/// `Message-ID` has no index, so it reads the headers of the mail from the
/// address of the account (index `header_from_addr`).
pub fn draft_message(c: &Connection, draft: i64) -> Result<Option<DraftMessage>> {
    let mut st = c.prepare_cached(&format!(
        "WITH found AS MATERIALIZED (
           SELECT m.id, EXISTS (SELECT 1 FROM message_label ml JOIN label l ON l.id = ml.label_id
                                WHERE ml.message_id = m.id AND l.provider_id = 'DRAFT') AS draft,
                  EXISTS (SELECT 1 FROM message_label ml JOIN label l ON l.id = ml.label_id
                          WHERE ml.message_id = m.id AND l.provider_id = 'TRASH') AS trash
           FROM draft d
           CROSS JOIN account a ON a.id = d.account_id
           CROSS JOIN header h ON h.from_addr IN (a.address, lower(a.address))
           CROSS JOIN message m ON m.id = h.message_id
           WHERE d.id = ?1 AND {SAME_ID}
             AND m.account_id = d.account_id AND m.gone_at IS NULL)
         SELECT id, trash FROM found WHERE trash OR draft ORDER BY trash LIMIT 3",
    ))?;
    let found = st
        .query_map([draft], |r| {
            Ok(DraftMessage {
                message: r.get(0)?,
                trashed: r.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    // The drafts come first. A second one of the same kind is no answer.
    Ok(match found[..] {
        [] => None,
        [first, second, ..] if first.trashed == second.trashed => None,
        [first, ..] => Some(first),
    })
}

/// True if the draft `draft` is in the trash, or if a `trash` of its message
/// is approved or goes out now. It then takes no change and no send. The
/// mirror can be behind, so the apply also asks the provider
/// (`DraftRaw::trashed`).
pub fn draft_trashed(c: &Connection, draft: i64) -> Result<bool> {
    let Some(m) = draft_message(c, draft)? else {
        return Ok(false);
    };
    Ok(m.trashed
        || c.query_row(
            "SELECT EXISTS (SELECT 1 FROM action_message am
               JOIN changeset_action a ON a.id = am.action_id
               LEFT JOIN ledger l ON l.action_id = a.id
               WHERE am.message_id = ?1 AND a.verb = 'trash'
                 AND (a.state = 'approved' OR l.state = 'writing'))",
            [m.message],
            |r| r.get(0),
        )?)
}

/// The drafts that can be in the trash. It reads the headers of the mail from
/// the addresses of the accounts one after the other, and keeps in memory only
/// the drafts that did not leave: a mailbox can have very many sent mails.
const MAYBE: &str = "WITH open(id, account_id, hdr) AS MATERIALIZED (
     SELECT id, account_id, lower(trim(message_id_hdr, ' <>')) FROM draft
     WHERE sent_at IS NULL)
   SELECT open.id
   FROM account a
   CROSS JOIN header h ON h.from_addr IN (a.address, lower(a.address))
   CROSS JOIN open ON open.hdr = lower(trim(h.message_id_hdr, ' <>')) AND open.account_id = a.id
   CROSS JOIN message m ON m.id = h.message_id AND m.account_id = a.id AND m.gone_at IS NULL
   WHERE EXISTS (SELECT 1 FROM message_label ml JOIN label l ON l.id = ml.label_id
                 WHERE ml.message_id = m.id AND l.provider_id = 'TRASH')
      OR EXISTS (SELECT 1 FROM action_message am JOIN changeset_action a ON a.id = am.action_id
                 WHERE am.message_id = m.id AND a.verb = 'trash')";

/// Each draft in the trash ([`draft_trashed`]), for a list of drafts. One pass
/// over the mail from the addresses of the accounts, and not one for each draft.
pub fn trashed_drafts(c: &Connection) -> Result<HashSet<i64>> {
    let maybe = c
        .prepare_cached(MAYBE)?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<HashSet<i64>>>()?;
    let mut trashed = HashSet::new();
    for draft in maybe {
        if draft_trashed(c, draft)? {
            trashed.insert(draft);
        }
    }
    Ok(trashed)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The list of the Outbox reads each header of the sent mail, so it must not
    /// keep them: the only table in memory is the one of the open drafts.
    #[test]
    fn the_trashed_drafts_keep_no_mail_in_memory() {
        let dir = std::env::temp_dir().join(format!("iris-trash-plan-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = iris_store::Store::open(&dir).unwrap();
        let plan: Vec<String> = store
            .read(|c| {
                let mut st = c.prepare(&format!("EXPLAIN QUERY PLAN {MAYBE}"))?;
                let rows = st.query_map([], |r| r.get(3))?;
                Ok(rows.collect::<rusqlite::Result<_>>()?)
            })
            .unwrap();
        let kept: Vec<_> = plan.iter().filter(|p| p.contains("MATERIALIZE")).collect();
        assert_eq!(kept, ["MATERIALIZE open"], "{plan:#?}");
        assert!(!plan.iter().any(|p| p.contains("TEMP B-TREE")), "{plan:#?}");
        let used = |part: &str| plan.iter().any(|p| p.contains(part));
        assert!(used("SEARCH h USING INDEX header_from_addr"), "{plan:#?}");
        assert!(used("SEARCH open USING AUTOMATIC"), "{plan:#?}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
