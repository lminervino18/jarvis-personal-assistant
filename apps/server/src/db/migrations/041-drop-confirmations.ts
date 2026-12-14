export const sql = /* sql */ `
ALTER TABLE messages ADD COLUMN owner_authenticated INTEGER NOT NULL DEFAULT 0 CHECK (owner_authenticated IN (0, 1));
UPDATE messages
SET content = 'La solicitud de confirmación anterior quedó cerrada. Si todavía querés que haga esa acción, indicame qué necesitás.'
WHERE role = 'assistant'
  AND EXISTS (
    SELECT 1 FROM pending_actions
    WHERE pending_actions.conversation_id = messages.conversation_id
      AND pending_actions.status = 'pending'
      AND (
        pending_actions.turn_id = messages.turn_id
        OR EXISTS (
          SELECT 1 FROM json_each(messages.cards_json) AS card
          WHERE json_extract(card.value, '$.kind') = 'confirm'
            AND json_extract(card.value, '$.actionId') = pending_actions.id
        )
      )
  );

UPDATE conversations
SET summary = NULL, summary_through_rid = 0
WHERE id IN (SELECT conversation_id FROM pending_actions WHERE status = 'pending');

UPDATE messages
SET cards_json = COALESCE(
  (
    SELECT json_group_array(json(value))
    FROM json_each(messages.cards_json)
    WHERE COALESCE(json_extract(value, '$.kind'), '') != 'confirm'
  ),
  '[]'
)
WHERE cards_json LIKE '%"confirm"%';

-- Keep the legacy shape readable by the preceding release during rollback.
DELETE FROM pending_actions;
UPDATE pending_ai_turns SET skip_confirmations = 0 WHERE skip_confirmations != 0;
UPDATE conversations SET claude_session_id = NULL, session_turns = 0 WHERE claude_session_id IS NOT NULL;
`;
