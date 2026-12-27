//! The part of migration 83 that needs more than SQL (issue 1251).

use rusqlite::Connection;

use crate::Result;

/// Make each entry of a `trash` that an older undo ended too early undoable
/// again.
///
/// An older whole undo made its entry `undone`, also if step 1 changed a
/// message and step 2 did not put it in place. `undone` refuses a new undo.
/// So the entry goes back to its state before the undo. The entries of the
/// undo stay.
///
/// An entry changes only if it has a message that step 1 changed, that is
/// not back (`ledger_message_back`, after the SQL of the migration), and that
/// is at one of these places in the mirror now:
/// - In the trash.
/// - In the inbox, and a different entry changed it before step 2, so step 2
///   skipped it. With no such entry, step 2 found it out of the inbox, and
///   the person moved it to the inbox later. This move stays.
///
/// Each undo of the entry counts, not only the last one: the undo of some
/// messages could leave one, and the undo of the others then made the entry
/// `undone`. If the step 1 of the message was taken back, the entry keeps its
/// state.
///
/// A state of the ledger only moves forward (the triggers `ledger_change` and
/// `action_state`). This is the one exception, so the function removes the two
/// triggers and makes them again with their own text, in the transaction of
/// the migration.
pub(crate) fn reopen_ended_too_early(tx: &Connection) -> Result<()> {
    let entries: Vec<i64> = tx
        .prepare(
            "SELECT DISTINCT o.id FROM ledger o
             JOIN ledger_undo u1 ON u1.ledger_id = o.id AND u1.step = 1
             JOIN ledger l1 ON l1.action_id = u1.action_id
             JOIN changeset_action a1 ON a1.id = l1.action_id
             JOIN changeset_action a2 ON a2.changeset_id = a1.changeset_id
             JOIN ledger_undo u2 ON u2.action_id = a2.id AND u2.ledger_id = o.id AND u2.step = 2
             JOIN ledger l2 ON l2.action_id = a2.id
             JOIN ledger_message x ON x.ledger_id = l1.id AND x.done = 1
             JOIN action_message t ON t.action_id = a2.id AND t.message_id = x.message_id
             JOIN ledger_message_back k ON k.ledger_id = o.id AND k.message_id = x.message_id
               AND k.back = 0
             JOIN message m ON m.id = x.message_id AND m.gone_at IS NULL
             WHERE o.state = 'undone'
               AND NOT EXISTS (SELECT 1 FROM ledger_undo n
                               JOIN ledger ln ON ln.action_id = n.action_id
                               JOIN ledger_message z ON z.ledger_id = ln.id AND z.done = 1
                                 AND z.message_id = x.message_id
                               WHERE n.ledger_id = l1.id)
               AND EXISTS (
                 SELECT 1 FROM message_label ml JOIN label b ON b.id = ml.label_id
                 WHERE ml.message_id = x.message_id
                   AND (b.provider_id = 'TRASH'
                        OR (b.provider_id = 'INBOX'
                            AND EXISTS (SELECT 1 FROM ledger_message y
                                        WHERE y.message_id = x.message_id AND y.ledger_id > o.id
                                          AND y.ledger_id < l2.id AND y.ledger_id <> l1.id
                                          AND (y.done = 1 OR y.listed = 'unknown')))))",
        )?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    if entries.is_empty() {
        return Ok(());
    }
    let mut triggers = Vec::new();
    for name in ["ledger_change", "action_state"] {
        let text: String = tx.query_row(
            "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?1",
            [name],
            |r| r.get(0),
        )?;
        tx.execute_batch(&format!("DROP TRIGGER {name};"))?;
        triggers.push(text);
    }
    for id in entries {
        // The trigger `ledger_state` gives the action the same state.
        tx.execute(
            "UPDATE ledger SET undone_by = NULL,
               state = CASE WHEN error IS NULL THEN 'applied' ELSE 'failed' END
             WHERE id = ?1",
            [id],
        )?;
    }
    for text in triggers {
        tx.execute_batch(&text)?;
    }
    Ok(())
}
