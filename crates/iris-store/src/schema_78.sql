-- Migration 78: `new` of a conversation counts only the mails after your own
-- last mail (specification 1, section 6.3). The engine writes `new` when the
-- thread changes, so an answered conversation of an older store keeps its old
-- count, and stays in the brief. Compute each conversation with something new
-- again, one time (`iris_talk::update_due`).
INSERT INTO talk_due(thread_id)
  SELECT DISTINCT m.thread_id
    FROM item i JOIN item_source s ON s.item_id = i.id AND s.role = 'origin'
    JOIN message m ON m.id = s.message_id
   WHERE i.form = 'conversation' AND i.doc ->> '$.new' > 0
     AND NOT EXISTS (SELECT 1 FROM talk_due d WHERE d.thread_id = m.thread_id);
