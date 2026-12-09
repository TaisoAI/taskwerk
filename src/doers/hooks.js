/**
 * The contract between a doer and whoever supervises it.
 *
 * beforeToolCall(event) -> { allow: boolean, reason?: string }
 *   event = { doer, turn, id, tool, args }
 *   Called before every tool call. If allow is false the doer must not execute
 *   the call; it reports the reason to the model as the tool result.
 *
 * afterToolCall(event, result) -> { halt?: boolean, reason?: string, steer?: string } | void
 *   Called after every tool call (including blocked ones). halt stops the run;
 *   steer injects a user message before the next model call.
 */
export const allowAll = {
  async beforeToolCall() {
    return { allow: true };
  },
  async afterToolCall() {
    return {};
  },
};
