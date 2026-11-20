-- SC-053: agent_profiles.active_chat_count drifted (even to -1) because some transitions released or
-- claimed a slot twice. Recompute it once from the conversations each agent actually holds.
-- The API now keeps the counter in sync after every transition (ConversationsService.syncAgentLoad).
UPDATE `agent_profiles` ap
SET ap.`active_chat_count` = (
  SELECT COUNT(*)
  FROM `conversations` c
  WHERE c.`assigned_agent_id` = ap.`user_id`
    AND c.`status` = 'AGENT_ACTIVE'
    AND c.`handler_type` = 'HUMAN'
);
