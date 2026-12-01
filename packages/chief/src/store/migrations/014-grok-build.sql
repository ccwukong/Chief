-- The Cursor adapter became the Grok Build adapter (task 15.137): the agent is `grok-build` and its program is
-- `grok`, not `cursor-agent`. What chief remembered about the old adapter described a different program, so it
-- is dropped rather than carried over: a path to `cursor-agent` is not a path to `grok`, its model list is not
-- Grok's, and the MCP rows were only ever a cache of what that CLI reported.
DELETE FROM agent__mcp_servers WHERE adapter = 'cursor';
DELETE FROM agent__mcp_reads WHERE adapter = 'cursor';
DELETE FROM system__settings WHERE key LIKE 'cursor.%' OR key = 'models.cursor';

-- The one choice that is about the person and not the program: the default agent moves with the name.
UPDATE system__settings SET value_json = '"grok-build"' WHERE key = 'default-adapter' AND value_json = '"cursor"';
