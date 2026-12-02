/**
 * `no-raw-timers`: intervals, rAF and zero-delay timeouts in the web UI go through `packages/web/src/polling.ts`.
 * `task-id-in-todos`: a TODO/FIXME/HACK/XXX names a dev-plan id (`14.1`) or case id (`E14.1-1`).
 */

/** Only the directive form (marker followed by `:` or `(`); the bare word is prose. */
const TODO = /\b(TODO|FIXME|HACK|XXX)\b\s*[:(]/i;
const TASK_ID = /\b\d+\.\d+a?\b|\bE\d+\.\d+a?-\d+\b/;

const isZeroDelay = (node) => {
  const second = node.arguments?.[1];
  if (!second) return true; // setTimeout(fn) === setTimeout(fn, 0)
  return (second.type === "Literal" && second.value === 0) || (second.type === "TemplateLiteral" && second.quasis.length === 1 && second.quasis[0].value.raw === "0");
};

export const rules = {
  "no-raw-timers": {
    meta: {
      type: "problem",
      docs: { description: "Timers belong in src/polling.ts, so a page cannot paper over a missing signal" },
      schema: [],
      messages: {
        interval: "Do not start an interval here: use `usePolling(run, everyMs, deps)` from `src/polling.ts` (it stops on unmount and always calls the latest closure).",
        frame: "Do not use `requestAnimationFrame` in a page: the behaviour you want is a render, an effect, or `useReveal` from `src/polling.ts`.",
        zero: "A zero-delay `setTimeout` races the DOM. Use an effect for \"after render\", or `useReveal` from `src/polling.ts` for \"scroll to it after it exists\". A timeout with a real delay (debouncing typing) is fine.",
      },
    },
    create(context) {
      return {
        CallExpression(node) {
          const name = node.callee?.type === "Identifier" ? node.callee.name : null;
          if (name === "setInterval") context.report({ node, messageId: "interval" });
          else if (name === "requestAnimationFrame") context.report({ node, messageId: "frame" });
          else if (name === "setTimeout" && isZeroDelay(node)) context.report({ node, messageId: "zero" });
        },
      };
    },
  },

  "task-id-in-todos": {
    meta: {
      type: "problem",
      docs: { description: "A TODO/FIXME/HACK comment must name the task that will handle it" },
      schema: [],
      messages: {
        missing: "This comment promises later work but names no task. Add the dev-plan id (for example `(task 14.1)`), or do the work now: a TODO nobody can find is not tracked.",
      },
    },
    create(context) {
      return {
        Program() {
          for (const comment of context.sourceCode.getAllComments()) {
            if (!TODO.test(comment.value)) continue;
            if (TASK_ID.test(comment.value)) continue;
            context.report({ loc: comment.loc, messageId: "missing" });
          }
        },
      };
    },
  },
};

export const plugin = { meta: { name: "chief-local" }, rules };
