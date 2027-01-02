import { createRequire } from 'node:module';

// DSH 0.2 has no native root. Resolve 0.3's registry only when the host offers setRoot.
const require = createRequire(import.meta.url);

function nativeRegistry() {
  const { NativeToolRegistry } = require('@deepseek-ai/dsh-tools/pipeline');
  return new NativeToolRegistry();
}

// A host can present every tool as one run_code entry. Read the actual registrations
// on a private scope so another session keeps its own presentation and permissions.
export function toolRegistrations(ctx) {
  if (!ctx.tools.setRoot) return ctx.tools;
  const { createScope } = require('@deepseek-ai/dsh-scope');
  const view = nativeRegistry();
  createScope(ctx, view).ctx.tools.setRoot(view);
  return view;
}

// Read the global list before applying either Dot's or a hand's own restrictions.
export function globalToolNames(tools) {
  try { return (tools?.getAll?.() ?? tools?.schemas?.() ?? []).map((tool) => tool.name); }
  catch { return []; } // DSH emits tools/change when the registry becomes available.
}

// DSH 0.3's restrict() only covers inherited tools. A scoped native registry filters
// both the model's list and direct calls, even for tools installed on the agent itself.
export function scopeTools(tools, accepts, view = definition => definition) {
  const root = nativeRegistry();
  tools.setRoot({
    register: root.register.bind(root),
    include: root.include.bind(root),
    get: (name, scope) => accepts(name) ? view(root.get(name, scope)) : undefined,
    getAll: (scope) => root.getAll(scope).filter((t) => accepts(t.name)),
  });
}
