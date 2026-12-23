import { createTaskQueue, TaskError, checkCancelled, pause } from "./tasks.js";
import { observationRecords, textPage } from "./observations.js";
import { createSessions } from "./sessions.js";
import { FAST_PNG, PROTOCOL_VERSION, FEATURES, isAutomationPath, isTaskRequest, urlPatternError, matchesUrlPattern } from "./protocol.js";

const valueOf = (v) => v?.value;
const compact = (s, n = 180) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n);
const integer = (n, fallback, min, max) => {
  if (n === undefined) return fallback;
  if (!Number.isInteger(n) || n < min || n > max)
    throw new TaskError("invalid_request", `Expected integer ${min}–${max}`);
  return n;
};
const fail = (code, message, status) => {
  throw new TaskError(code, message, status);
};
const ACTIONS = new Set([
  "click",
  "double_click",
  "hover",
  "move",
  "drag",
  "type",
  "fill",
  "key",
  "scroll",
  "wait",
  "select",
  "check",
  "navigate",
  "focus",
  "assert",
  "repeat",
]);
const NODE_FUNCTION = `function(operation, args) {
  if (!this.isConnected) return {error:'stale_ref'};
  const view = this.ownerDocument.defaultView;
  const element = this.nodeType===1 ? this : this.parentElement;
  const hitTest = (x,y) => {
    let target=element;
    for(;;){
      const root=target.getRootNode();
      const hit=root.elementFromPoint?.(x,y);
      if(!hit || (hit!==target && !target.contains(hit)))return false;
      if(!root.host)return true;
      target=root.host;
    }
  };
  const runPrepare = () => {
    const chain=[];
    for(let n=element;n;n=n.parentElement||n.getRootNode().host)chain.push([n,n.scrollLeft,n.scrollTop]);
    const beforeX=view.scrollX, beforeY=view.scrollY;
    element.scrollIntoView({block:'center', inline:'center', behavior:'instant'});
    const r = element.getBoundingClientRect(), s = view.getComputedStyle(element);
    const visible = r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
    return {visible, disabled:element.matches(':disabled') || !!element.closest('[aria-disabled="true"]'),
      obscured:!hitTest(r.x+r.width/2,r.y+r.height/2), x:r.x+r.width/2, y:r.y+r.height/2, width:r.width, height:r.height, clientLeft:element.clientLeft, clientTop:element.clientTop,
      scrolled:beforeX!==view.scrollX||beforeY!==view.scrollY||chain.some(([n,x,y])=>n.scrollLeft!==x||n.scrollTop!==y),
      background:view.document.visibilityState==='hidden',
      viewport:{width:view.innerWidth,height:view.innerHeight}};
  };
  const runFocus = (a) => {
    const editable=this.isContentEditable || this.tagName==='TEXTAREA' || (this.tagName==='INPUT' && ['text','search','email','tel','url','password','number'].includes(this.type));
    if(!editable || this.readOnly) return {error:'not_editable'};
    this.focus();
    const active=this.getRootNode().activeElement;
    if(active!==this && !this.contains(active)) return {error:'focus_failed'};
    if (a.clear) {
      if (typeof this.select==='function') this.select();
      else if (this.isContentEditable) { const r=view.document.createRange(); r.selectNodeContents(this); const s=view.getSelection();s.removeAllRanges();s.addRange(r); }
      else return {error:'not_editable'};
    }
    return true;
  };
  const runSelect = (a) => {
    if (this.tagName!=='SELECT') return {error:'not_select'};
    // Each entry is an option value, or else the label the user sees.
    const wanted=Array.isArray(a.value)?a.value:[a.value];
    const values=[];
    for (const v of wanted) {
      const all=Array.from(this.options), tidy=t=>String(t).replace(/\\s+/g,' ').trim();
      let hits=all.filter(o=>o.value===v);
      if (!hits.length) hits=all.filter(o=>tidy(o.label)===tidy(v));
      if (!hits.length) return {error:'option_not_found'};
      if (new Set(hits.map(o=>o.value)).size>1) return {error:'option_ambiguous'};
      values.push(hits[0].value);
    }
    if (!this.multiple && values.length>1) return {error:'not_multiple_select'};
    if (Array.from(this.options).some(o=>values.includes(o.value) && (o.disabled||o.parentElement?.tagName==='OPTGROUP'&&o.parentElement.disabled))) return {error:'option_disabled'};
    for (const option of this.options) option.selected=values.includes(option.value);
    this.dispatchEvent(new view.Event('input',{bubbles:true}));this.dispatchEvent(new view.Event('change',{bubbles:true}));
    return {selected:Array.from(this.selectedOptions).map(o=>o.value)};
  };
  const runCheckState = () => {
    if (['checkbox','radio'].includes(this.type)) return {checked:this.checked,radio:this.type==='radio'};
    const role=this.getAttribute('role'), checked=this.getAttribute('aria-checked');
    if (!['checkbox','radio','switch'].includes(role)||!['true','false','mixed'].includes(checked)) return {error:'not_checkable'};
    return {checked:checked==='mixed'?null:checked==='true',radio:role==='radio'};
  };
  if (operation === 'hitTest') return {hittable:hitTest(args.x,args.y)};
  if (operation === 'prepare') return runPrepare();
  if (operation === 'prepare_focus') {
    const prep = runPrepare();
    if (!prep.visible) return {error:'element_not_visible'};
    if (prep.disabled) return {error:'element_disabled'};
    if (prep.obscured) return {error:'element_obscured'};
    const f = runFocus(args);
    if (f && f.error) return f;
    return {...prep, focused:true};
  }
  if (operation === 'prepare_select') {
    const prep = runPrepare();
    if (!prep.visible) return {error:'element_not_visible'};
    if (prep.disabled) return {error:'element_disabled'};
    if (prep.obscured) return {error:'element_obscured'};
    const sel = runSelect(args);
    if (sel && sel.error) return sel;
    return {...prep, selected:sel.selected};
  }
  if (operation === 'prepare_check') {
    const prep = runPrepare();
    if (!prep.visible) return {error:'element_not_visible'};
    if (prep.disabled) return {error:'element_disabled'};
    if (prep.obscured) return {error:'element_obscured'};
    const st = runCheckState();
    if (st && st.error) return st;
    if (st.checked === args.checked) return {...prep, checkState:st, alreadyMatched:true};
    if (st.radio && !args.checked) return {error:'not_checkable'};
    if (prep.background && (!args.button || args.button === 'left') && typeof element.click === 'function') {
      element.click();
      const after = runCheckState();
      if (after && after.error) return after;
      if (after.checked !== args.checked) return {error:'checked_state_mismatch'};
      return {...prep, checkState:after, domClicked:true};
    }
    return {...prep, checkState:st};
  }
  if (operation === 'prepare_click') {
    const prep = runPrepare();
    if (!prep.visible) return {error:'element_not_visible'};
    if (prep.disabled) return {error:'element_disabled'};
    if (prep.obscured) return {error:'element_obscured'};
    if (prep.background && (!args.button || args.button === 'left') && typeof element.click === 'function') {
      element.click();
      return {...prep, domClicked:true};
    }
    return prep;
  }
  if (operation === 'inspect') {
    const r=element.getBoundingClientRect(), s=view.getComputedStyle(element);
    return {visible:r.width>0 && r.height>0 && s.display!=='none' && s.visibility!=='hidden',
      enabled:!element.matches(':disabled') && !element.closest('[aria-disabled="true"]'),
      value:this.type==='password'?'[redacted]':this.value, text:(this.innerText||'').slice(0,400)};
  }
  if (operation === 'click') { if(typeof element.click!=='function')return false;element.click(); return true; }
  if (operation === 'scroll') {element.scrollBy({left:args.deltaX||0,top:args.deltaY||0,behavior:'instant'});return {scrollLeft:element.scrollLeft,scrollTop:element.scrollTop};}
  if (operation === 'focus') return runFocus(args);
  if (operation === 'select') return runSelect(args);
  if (operation === 'checkState') return runCheckState();
}`;

// A hidden tab can scroll its DOM without activating the Chrome tab/window.
// Resolve the container under the pointer so nested panels keep their meaning.
function scrollAtPoint({ x, y, deltaX = 0, deltaY = 0 }) {
  let element = document.elementFromPoint(x, y);
  while (element?.shadowRoot) {
    const inner = element.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === element) break;
    element = inner;
  }
  if (element?.matches('iframe, frame'))
    return { error: 'frame_target_required' };
  const root = document.scrollingElement;
  for (let node = element; node && node !== root; node = node.parentElement || node.getRootNode().host) {
    const style = getComputedStyle(node);
    const scrollY = deltaY && node.scrollHeight > node.clientHeight && /auto|scroll|overlay/.test(style.overflowY);
    const scrollX = deltaX && node.scrollWidth > node.clientWidth && /auto|scroll|overlay/.test(style.overflowX);
    if (scrollX || scrollY) {
      node.scrollBy({ left: deltaX, top: deltaY, behavior: 'instant' });
      return { scrollLeft: node.scrollLeft, scrollTop: node.scrollTop };
    }
  }
  window.scrollBy({ left: deltaX, top: deltaY, behavior: 'instant' });
  return { scrollLeft: window.scrollX, scrollTop: window.scrollY };
}

/** Browser-side executor. Local HTTP and remote hub both reach this instance. */
export function createAutomation({
  send,
  resolveTab,
  createTab,
  closeTab,
  listTabs,
  focusTab,
  runtimeInfo = () => ({}),
  publicTabId = (id) => id,
  onActivity = () => () => {},
  onSessionEvent = () => {},
}) {
  const states = new Map(),
    children = new Map(),
    queue = createTaskQueue();
  const sessions = createSessions({
    cancelTab: queue.cancelTab,
    cancelSession: queue.cancelSession,
    active: queue.active,
    onEvent: onSessionEvent,
  });
  const heldInputs = new Map();
  // Batch task id -> its child jobs, so cancelling a batch reaches every child
  // and its status reports how far it got.
  const batches = new Map();
  const publicBatch = (b) => ({
    id: b.id,
    kind: "batch",
    sessionId: b.sessionId,
    status: b.status,
    createdAt: b.createdAt,
    finishedAt: b.finishedAt,
    completedActions: b.children.filter((c) => c.status === "succeeded").length,
    children: b.children.map(({ id, taskId, status }) => ({ id, taskId, status })),
    ...(b.error ? { error: b.error } : {}),
  });
  function cancelBatch(b, reason = "task_cancelled") {
    if (b.finishedAt) return false;
    b.cancelled = reason;
    // Only jobs this batch created: ids are server-generated and each child
    // remembers the session it runs for, which the queue checks on cancel.
    for (const child of b.children)
      if (child.taskId && ["pending", "running"].includes(child.status)) {
        try { queue.cancel(child.taskId, reason, child.sessionId); } catch {}
      }
    return true;
  }
  // Tabs whose current /api/actions job opted into pipelined input (fastPath).
  const pipelined = new Set();
  const signals = new Map(),
    jobOrigins = new Map(),
    sessionOrigins = new Map();
  function state(tabId) {
    if (!states.has(tabId))
      states.set(tabId, {
        refs: new Map(),
        nodes: new Map(),
        ancestors: new Map(),
        next: 0,
        prefix: crypto.randomUUID().slice(0, 8),
        baselines: new Map(),
        shots: new Map(),
        sessions: new Map(),
        documents: new Map(),
        observeCache: new Map(),
        generation: 0,
        autoAttached: false,
      });
    return states.get(tabId);
  }
  function invalidate(tabId) {
    states.delete(tabId);
  }
  async function cdp(tabId, method, params = {}, sessionId) {
    const signal = signals.get(tabId);
    checkCancelled(signal);
    if (
      signal &&
      ["Input.dispatchMouseEvent", "Input.dispatchKeyEvent"].includes(method)
    ) {
      if (!heldInputs.has(tabId)) heldInputs.set(tabId, new Map());
      const held = heldInputs.get(tabId),
        key =
          method === "Input.dispatchMouseEvent"
            ? `mouse:${params.button}`
            : `key:${params.key}`;
      if (["mousePressed", "keyDown", "rawKeyDown"].includes(params.type))
        held.set(key, { method, params });
    }
    if (!signal) return send(tabId, method, params, sessionId);
    const held = heldInputs.get(tabId);
    return new Promise((resolve, reject) => {
      const abort = () =>
        reject(
          new TaskError(
            "task_cancelled",
            "Task cancelled; dispatched input is not replayed",
            409,
          ),
        );
      signal.addEventListener("abort", abort, { once: true });
      Promise.resolve()
        .then(() => {
          checkCancelled(signal);
          return send(tabId, method, params, sessionId);
        })
        .then((result) => {
          if (["mouseReleased", "keyUp"].includes(params.type))
            held?.delete(
              method === "Input.dispatchMouseEvent"
                ? `mouse:${params.button}`
                : `key:${params.key}`,
            );
          resolve(result);
        }, reject)
        .finally(() => signal.removeEventListener("abort", abort));
    });
  }
  // Tabs whose control was withdrawn (the user cancelled debugging, or the tab
  // closed). `send` attaches on demand, so cleanup must not touch them.
  const withdrawn = new Set();
  async function releaseInputs(tabId) {
    const held = heldInputs.get(tabId);
    heldInputs.delete(tabId);
    if (!held?.size || withdrawn.has(tabId)) return;
    await Promise.allSettled(
      [...held.values()].reverse().map(({ method, params }) => {
        const { text, ...rest } = params;
        return send(tabId, method, {
          ...rest,
          type:
            method === "Input.dispatchMouseEvent" ? "mouseReleased" : "keyUp",
        });
      }),
    );
  }
  async function evaluate(tabId, expression, sessionId) {
    const r = await cdp(
      tabId,
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
      sessionId,
    );
    if (r.exceptionDetails)
      fail(
        "evaluation_failed",
        r.exceptionDetails.text || "Page evaluation failed",
        422,
      );
    return r.result?.value;
  }
  const metadataExpression = `Promise.resolve({url:location.href,title:document.title,viewport:{width:innerWidth,height:innerHeight,scrollX,scrollY,dpr:devicePixelRatio},readyState:document.readyState,background:document.visibilityState==='hidden'})`;
  async function frameSession(tabId, frameId) {
    const st = state(tabId);
    const child = children.get(tabId)?.get(frameId);
    if (child) return child.sessionId;
    if (st.sessions.has(frameId)) return st.sessions.get(frameId);
    const attached = await cdp(tabId, "Target.attachToTarget", {
      targetId: frameId,
      flatten: true,
    });
    st.sessions.set(frameId, attached.sessionId);
    return attached.sessionId;
  }
  async function ensureAutoAttach(tabId) {
    const st = state(tabId);
    if (st.autoAttached) return;
    await cdp(tabId, "Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    });
    st.autoAttached = true;
  }
  async function frameAx(tabId, frameId, sessionId) {
    try {
      const { nodes } = await cdp(tabId, "Accessibility.getFullAXTree", { frameId }, sessionId);
      return { nodes, sessionId };
    } catch {
      sessionId = await frameSession(tabId, frameId);
      const { nodes } = await cdp(tabId, "Accessibility.getFullAXTree", {}, sessionId);
      return { nodes, sessionId };
    }
  }
  // Every frame of the page, parents first, including out-of-process iframes
  // that only exist as attached targets. `read` returns the session that the
  // frame's children are reachable through.
  async function walkFrames(tabId, mainTree, read, onError) {
    const seen = new Set();
    const visit = async (entry, parentId, session) => {
      seen.add(entry.frame.id);
      const sessionId = await read(entry.frame, parentId, session);
      await Promise.all((entry.childFrames || []).map((child) => visit(child, entry.frame.id, sessionId)));
    };
    await visit(mainTree);
    const detached = [...(children.get(tabId)?.values() || [])].filter(
      (child) => child.targetInfo.type === "iframe" && !seen.has(child.targetInfo.targetId),
    );
    await Promise.all(
      detached.map(async (child) => {
        try {
          const { frameTree } = await cdp(tabId, "Page.getFrameTree", {}, child.sessionId);
          await visit(frameTree, frameTree.frame.parentId || mainTree.frame.id, child.sessionId);
        } catch (error) {
          onError(child.targetInfo.targetId, error);
        }
      }),
    );
  }
  const axName = (node) => {
    const name = String(valueOf(node.name) || "").replace(/\s+/g, " ").trim();
    return valueOf(node.role) === "RootWebArea" ? name.replace(/^[🔵⚪]+\s*/u, "") : name;
  };
  // Nodes that carry no information of their own are left out of every read.
  const UNNAMED_LAYOUT = new Set(["none", "generic", "LabelText", "paragraph", "Legend", "MenuListPopup"]);
  const isLayoutOnly = (role, name) => role === "InlineTextBox" || (!name && UNNAMED_LAYOUT.has(role));
  // The main document's nodes for one role. On a big page Chromium filters
  // them itself, several times faster than sending every node out. It answers at
  // the next frame, so that is slower on a small page and never happens in a
  // hidden tab: both get the full read, as does a query that is late because
  // the tab was hidden meanwhile.
  async function mainFrameRole(tabId, frameId, role) {
    const all = async () => (await frameAx(tabId, frameId)).nodes;
    const elements = await evaluate(tabId, "document.visibilityState==='visible'?document.getElementsByTagName('*').length:0");
    if (!(elements >= 400)) return all();
    const { result } = await cdp(tabId, "Runtime.evaluate", { expression: "document" });
    let timer;
    try {
      const late = new Promise((resolve) => { timer = setTimeout(resolve, 200 + elements / 10, null); });
      const query = cdp(tabId, "Accessibility.queryAXTree", { objectId: result.objectId, role }).then((r) => r.nodes, () => null);
      return (await Promise.race([query, late])) || (await all());
    } finally {
      clearTimeout(timer);
      void cdp(tabId, "Runtime.releaseObject", { objectId: result.objectId }).catch(() => {});
    }
  }
  // Every element with one role, by the same rules as a full read but without
  // building the snapshot: hidden, ignored and layout-only nodes are dropped.
  async function findByRole(tabId, role) {
    const [{ frameTree }] = await Promise.all([cdp(tabId, "Page.getFrameTree"), ensureAutoAttach(tabId)]);
    const found = [], mainId = frameTree.frame.id;
    await walkFrames(tabId, frameTree, async (frame, parentId, session) => {
      const main = frame.id === mainId;
      const ax = main
        ? { nodes: await mainFrameRole(tabId, mainId, role) }
        : await frameAx(tabId, frame.id, session).catch((error) => {
            if (error.code === "task_cancelled") throw error;
            return { nodes: [], sessionId: session };
          });
      for (const node of ax.nodes || []) {
        if (node.ignored || valueOf(node.role) !== role || !node.backendDOMNodeId) continue;
        const name = axName(node);
        if (!isLayoutOnly(role, name))
          found.push({ name, frameId: frame.id, node: { backendId: node.backendDOMNodeId, frameId: main ? undefined : frame.id, sessionId: ax.sessionId } });
      }
      return ax.sessionId;
    }, () => {});
    return found;
  }
  async function tree(tabId, includeTarget) {
    const st = state(tabId);
    const [meta, frames, mainAxResult] = await Promise.all([
      evaluate(tabId, metadataExpression),
      cdp(tabId, "Page.getFrameTree"),
      cdp(tabId, "Accessibility.getFullAXTree", {}).catch(() => null),
      ensureAutoAttach(tabId),
    ]);
    const nodes = [],
      warnings = [],
      frameInfo = [];
    const redundantRefs = new Set();
    const rendererDOM = new Map();
    const allowedLinkUrl = (raw) => {
      if (typeof raw !== "string" || !raw) return null;
      try {
        const u = new URL(raw);
        return ["http:", "https:", "mailto:", "tel:"].includes(u.protocol) ? u.href : null;
      } catch {
        return null;
      }
    };
    async function urlsFor(sessionId) {
      const key = sessionId || "main";
      if (!rendererDOM.has(key))
        rendererDOM.set(
          key,
          (async () => {
            const result = await cdp(
              tabId,
              "DOMSnapshot.captureSnapshot",
              { computedStyles: [] },
              sessionId,
            );
            const urls = new Map(),
              strings = result.strings;
            for (const doc of result.documents) {
              const base = strings[doc.baseURL] || strings[doc.documentURL];
              for (let i = 0; i < doc.nodes.backendNodeId.length; i++) {
                const attrs = doc.nodes.attributes[i] || [];
                for (let j = 0; j < attrs.length; j += 2)
                  if (strings[attrs[j]] === "href") {
                    try {
                      const url = new URL(strings[attrs[j + 1]], base);
                      if (
                        ["http:", "https:", "mailto:", "tel:"].includes(
                          url.protocol,
                        )
                      )
                        urls.set(doc.nodes.backendNodeId[i], url.href);
                    } catch {}
                  }
              }
            }
            return urls;
          })().catch((error) => {
            warnings.push({
              code: "link_metadata_unavailable",
              message: error.message,
            });
            return new Map();
          }),
        );
      return rendererDOM.get(key);
    }
    const mainFrameId = frames.frameTree.frame.id;
    const read = async (frame, parent, session) => {
      const frameId = frame.id;
      let result = frameId === mainFrameId ? mainAxResult : null,
        sessionId = session;
      if (!result) {
        try {
          result = await frameAx(tabId, frameId, session);
          sessionId = result.sessionId;
        } catch (inner) {
          warnings.push({ frameId, code: "frame_unavailable", message: inner.message });
        }
      }
      frameInfo.push({ id: frameId, parentId: parent, url: frame.url, sessionId });
      const rawAxNodes = result?.nodes || [];
      // Chromium AX tree already includes resolved `url` on link nodes; only fall
      // back to heavy DOMSnapshot.captureSnapshot if a non-ignored link lacks it.
      const needsDomUrls = rawAxNodes.some(
        (n) =>
          !n.ignored &&
          valueOf(n.role) === "link" &&
          !(n.properties || []).some((p) => p.name === "url" && valueOf(p.value)),
      );
      const urls = needsDomUrls ? await urlsFor(sessionId) : new Map();
      const axNodes = new Map(rawAxNodes.map((node) => [node.nodeId, node]));
      // CDP returns nodes breadth first. Flatten only after walking childIds,
      // otherwise children of omitted paragraphs move behind later siblings.
      const ordered = [], seen = new Set();
      const walk = (node) => {
        if (!node || seen.has(node.nodeId)) return;
        seen.add(node.nodeId);
        ordered.push(node);
        for (const id of node.childIds || []) walk(axNodes.get(id));
      };
      for (const node of axNodes.values())
        if (!axNodes.has(node.parentId)) walk(node);
      for (const node of axNodes.values()) walk(node);
      for (const node of ordered) {
        const selectedRoot = includeTarget && includeTarget.backendId === node.backendDOMNodeId &&
          frameId === (includeTarget.frameId || frames.frameTree.frame.id);
        if (node.ignored && !selectedRoot) continue;
        const role = valueOf(node.role),
          name = axName(node);
        if (isLayoutOnly(role, name) && !(selectedRoot && role !== "InlineTextBox")) continue;
        const backendId = node.backendDOMNodeId;
        const key = `${frameId}:${backendId}`;
        const ancestry = [];
        for (
          let parent = axNodes.get(node.parentId), depth = 0;
          parent && depth++ < 100;
          parent = axNodes.get(parent.parentId)
        )
          if (parent.backendDOMNodeId)
            ancestry.push(`${frameId}:${parent.backendDOMNodeId}`);
        st.ancestors.set(key, ancestry);
        let ref;
        if (backendId) {
          ref = st.nodes.get(key);
          if (!ref) {
            ref = `e${st.prefix}_${++st.next}`;
            st.nodes.set(key, ref);
          }
          st.refs.set(ref, { backendId, frameId, sessionId });
        }
        if (role === "StaticText" && ref) {
          let ancestor = axNodes.get(node.parentId),
            depth = 0;
          while (ancestor && depth++ < 100) {
            if (
              ["button", "link", "heading", "option"].includes(
                valueOf(ancestor.role),
              ) &&
              String(valueOf(ancestor.name) || "").replace(/\s+/g, " ").trim() === name
            ) {
              redundantRefs.add(ref);
              break;
            }
            ancestor = axNodes.get(ancestor.parentId);
          }
        }
        const properties = Object.fromEntries(
          (node.properties || [])
            .filter((p) =>
              [
                "disabled",
                "checked",
                "selected",
                "expanded",
                "required",
                "focused",
                "level",
              ].includes(p.name),
            )
            .map((p) => [p.name, valueOf(p.value)]),
        );
        // AX may expose password values depending on browser/platform; never emit them.
        const val =
          role === "textbox" || role === "searchbox"
            ? undefined
            : valueOf(node.value);
        const axUrlProp =
          role === "link"
            ? (node.properties || []).find((p) => p.name === "url")
            : null;
        const resolvedUrl =
          urls.get(backendId) ||
          (axUrlProp ? allowedLinkUrl(valueOf(axUrlProp.value)) : null);
        nodes.push({
          ref,
          role,
          name,
          ...(val !== undefined && val !== "" ? { value: val } : {}),
          ...(resolvedUrl ? { url: resolvedUrl } : {}),
          ...properties,
          frameId,
        });
      }
      return sessionId;
    };
    await walkFrames(tabId, frames.frameTree, read, (frameId, error) =>
      warnings.push({ frameId, code: "frame_unavailable", message: error.message }));
    const active = new Set(nodes.map((n) => n.ref).filter(Boolean));
    for (const [ref, node] of st.refs)
      if (!active.has(ref)) {
        st.refs.delete(ref);
        st.nodes.delete(`${node.frameId}:${node.backendId}`);
        st.ancestors.delete(`${node.frameId}:${node.backendId}`);
      }
    const byRef = new Map(nodes.filter((n) => n.ref).map((n) => [n.ref, n]));
    for (const node of nodes) {
      const backend = st.refs.get(node.ref);
      if (!backend) continue;
      const ancestors = (
        st.ancestors.get(`${node.frameId}:${backend.backendId}`) || []
      )
        .map((key) => byRef.get(st.nodes.get(key)))
        .filter(Boolean);
      if (ancestors[0]) node.parentRef = ancestors[0].ref;
      const scope = ancestors.find(
        (n) =>
          n.name &&
          ["group", "form", "region", "navigation", "dialog"].includes(n.role),
      );
      if (scope) node.within = scope.ref;
    }
    // Each frame has its own AX root. Join it to the embedding element so a
    // main/article subtree includes its frames at their actual document position.
    const childFrames = frameInfo.filter((f) => f.parentId);
    if (childFrames.length) {
      // Owner lookups run in parallel, but scopes are joined parent-first: a
      // grandchild copies its owner's ancestry, so the owner's own frame must
      // already be joined to the outer document, whatever order CDP answers in.
      const depth = (frame) => {
        let d = 0;
        for (let f = frame; f?.parentId && d <= frameInfo.length; d++)
          f = frameInfo.find((x) => x.id === f.parentId);
        return d;
      };
      const owners = await Promise.all(
        childFrames.map(async (frame) => {
          const parent = frameInfo.find((f) => f.id === frame.parentId);
          try {
            return { frame, owner: await cdp(tabId, "DOM.getFrameOwner", { frameId: frame.id }, parent?.sessionId) };
          } catch (error) {
            return { frame, error };
          }
        }),
      );
      owners.sort((a, b) => depth(a.frame) - depth(b.frame));
      for (const { frame, owner, error } of owners) {
        try {
          if (error) throw error;
          const ownerRef = st.nodes.get(`${frame.parentId}:${owner.backendNodeId}`);
          const root = nodes.find(
            (n) => n.frameId === frame.id && n.role === "RootWebArea",
          );
          if (!ownerRef || !root)
            throw new Error("Frame has no accessible embedding element or root");
          root.parentRef = ownerRef;
          const ownerKey = `${frame.parentId}:${owner.backendNodeId}`;
          const outerAncestors = [ownerKey, ...(st.ancestors.get(ownerKey) || [])];
          for (const node of nodes) {
            if (node.frameId !== frame.id || !node.ref) continue;
            const key = `${frame.id}:${st.refs.get(node.ref).backendId}`;
            st.ancestors.set(key, [
              ...(st.ancestors.get(key) || []),
              ...outerAncestors,
            ]);
          }
        } catch (error) {
          warnings.push({
            frameId: frame.id,
            code: "frame_unattached",
            message: error.message,
          });
        }
      }
    }
    st.frames = frameInfo;
    return {
      ...meta,
      nodes,
      redundantRefs,
      frames: frameInfo.map(({ sessionId, ...f }) => f),
      warnings,
    };
  }
  async function awaitPaint(tabId, sessionId) {
    // Input acknowledgement precedes paint/compositor scrolling. Wait for a
    // rendered frame on visible tabs; background tabs throttle rAF so flush
    // layout and yield a macrotask instead of stalling 100ms on a dead timer.
    await evaluate(
      tabId,
      `new Promise(resolve=>{if(document.visibilityState==='hidden'){void document.documentElement?.offsetHeight;setTimeout(resolve,0);return;}const timer=setTimeout(resolve,40);requestAnimationFrame(()=>requestAnimationFrame(()=>{clearTimeout(timer);resolve();}));})`,
      sessionId,
    );
  }
  // After a wheel dispatch: wait only until the viewport has actually moved
  // (first frame where scrollX/scrollY differ from `before`), at most two
  // frames or 40 ms, and return the post-scroll metadata in the same
  // evaluation. The old awaitPaint always burned two frames and a second
  // metadata round trip. Background tabs flush layout and yield once.
  async function awaitScrollSettled(tabId, before, sessionId) {
    const { scrollX: bx, scrollY: by } = before.viewport;
    return evaluate(
      tabId,
      `new Promise(resolve=>{const meta=()=>({url:location.href,title:document.title,viewport:{width:innerWidth,height:innerHeight,scrollX,scrollY,dpr:devicePixelRatio},readyState:document.readyState,background:document.visibilityState==='hidden'});if(document.visibilityState==='hidden'){void document.documentElement?.offsetHeight;setTimeout(()=>resolve(meta()),0);return;}const timer=setTimeout(()=>resolve(meta()),40);let frames=0;const tick=()=>{frames++;if(scrollX!==${JSON.stringify(bx)}||scrollY!==${JSON.stringify(by)}||frames>=2){clearTimeout(timer);resolve(meta());return;}requestAnimationFrame(tick);};requestAnimationFrame(tick);})`,
      sessionId,
    );
  }
  function fnv1aHex(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, "0");
  }
  // Actions answer only once the page has reacted: the document is ready, has
  // stopped changing and shows no loading notice. Bounded, so a page that never
  // stops moving costs at most the cap. Polled from here because a hidden tab's
  // own timers are throttled to a second.
  const settleProbe = `(() => {
    const s = window.__relaySettle || (window.__relaySettle = (() => {
      const state = { last: Date.now() };
      // Only the body: the relay's own activity icon keeps changing the head.
      new MutationObserver((records) => { if (records.some((r) => document.body?.contains(r.target))) state.last = Date.now(); }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
      return state;
    })());
    if (document.readyState === 'loading') return false;
    if (Date.now() - s.last < 400) return false;
    if (document.querySelector('[aria-busy="true"]')) return false;
    return !/(^|\\n)[ \\t]*(loading|please wait)\\b[^\\n]{0,40}(\\u2026|\\.\\.\\.)[ \\t]*($|\\n)/i.test(document.body?.innerText || '');
  })()`;
  async function settle(tabId, signal, capMs = 4000) {
    const end = Date.now() + capMs;
    await pause(100, signal);
    while (Date.now() < end) {
      try {
        if (await evaluate(tabId, settleProbe)) return true;
      } catch {
        // A navigation replaced the document; look again in the new one.
      }
      await pause(75, signal);
    }
    return false;
  }
  async function observe(tabId, options = {}) {
    const rawMode = options.mode || "snapshot";
    if (!["snapshot", "read", "both", "screenshot", "compact"].includes(rawMode))
      fail("invalid_request", "Unknown observation mode");
    const isCompact = rawMode === "compact" || options.compact === true || options.compact === "true";
    const effectiveMode = rawMode === "compact" ? "snapshot" : rawMode;
    const st = state(tabId);
    const generation = st.generation;
    const maxLength = integer(options.maxLength, 20000, 100, 100000);
    const cacheMs = options.cacheMs !== undefined ? integer(Number(options.cacheMs), 0, 0, 60000) : 0;
    const cacheKey = JSON.stringify([
      String(options.sessionId || "default").slice(0, 128),
      rawMode,
      isCompact,
      options.diff === true,
      maxLength,
      options.target || null,
      options.includeNodes === true || options.includeNodes === "true",
    ]);
    // The cache is opt-in (cacheMs) and keyed on the requested representation.
    // A hit also needs no action/evaluation since capture and a still-valid
    // continuation for any cursor it hands out.
    if (cacheMs > 0 && !options.cursor && !options.includeNodes && effectiveMode !== "screenshot" && effectiveMode !== "both") {
      const cached = st.observeCache.get(cacheKey);
      if (
        cached &&
        cached.generation === st.generation &&
        Date.now() - cached.capturedAt <= cacheMs &&
        (!cached.result.nextCursor || st.documents.has(cached.result.observationId))
      ) {
        if (options.ifNoneMatch && options.ifNoneMatch === cached.etag) {
          return {
            ...cached.result,
            snapshot: "",
            notModified: true,
            cached: true,
          };
        }
        return { ...cached.result, cached: true };
      }
    }
    const saveBaseline = (key, value) => {
      if ((st.baselines.get(key)?.capturedAt || 0) > value.capturedAt) return;
      if (st.baselines.size >= 50 && !st.baselines.has(key))
        st.baselines.delete(st.baselines.keys().next().value);
      st.baselines.set(key, value);
    };
    if (options.cursor) {
      const match = /^(obs_[\w-]+):(\d+)$/.exec(String(options.cursor));
      const saved = match && st.documents.get(match[1]);
      if (!saved)
        fail(
          "stale_observation",
          "Observation expired or navigation invalidated it; read the page again",
          409,
        );
      const offset = Number(match[2]);
      if (
        !Number.isSafeInteger(offset) ||
        offset >= saved.text.length ||
        offset > saved.seenThrough
      )
        fail("invalid_cursor", "Invalid observation cursor");
      const page = textPage(saved.text, offset, maxLength);
      saved.seenThrough = Math.max(saved.seenThrough, page.end);
      if (saved.seenThrough === saved.text.length)
        saveBaseline(saved.baselineKey, {
          url: saved.meta.url,
          records: saved.records,
          capturedAt: saved.meta.capturedAt,
        });
      return {
        ...saved.meta,
        ...page,
        observationId: match[1],
        nextCursor: page.truncated ? `${match[1]}:${page.end}` : null,
      };
    }
    const mode = effectiveMode;
    if (mode === "screenshot" || mode === "both" || options.awaitPaint === true)
      await awaitPaint(tabId);
    if (mode === "screenshot") return screenshot(tabId, options);
    let root;
    if (options.target) root = await resolveNode(tabId, options.target);
    const data = await tree(tabId, root);
    const capturedAt = Date.now();
    const rootRef = root && st.nodes.get(`${root.frameId || data.frames[0]?.id}:${root.backendId}`);
    if (root && !rootRef)
      fail("stale_ref", "Requested subtree disappeared; observe again", 409);
    const records = observationRecords(data, { mode, rootRef, compact: isCompact });
    const session = String(options.sessionId || "default").slice(0, 128);
    const baselineKey = JSON.stringify([
      session,
      rawMode,
      isCompact ? "compact" : "full",
      rootRef || "page",
    ]);
    const previous = st.baselines.get(baselineKey);
    let lines = [...records.values()],
      diff = false;
    if (options.diff === true && previous?.url === data.url) {
      diff = true;
      lines = [];
      for (const [key, line] of previous.records)
        if (!records.has(key)) lines.push(`- ${line}`);
      for (const [key, line] of records)
        if (previous.records.get(key) !== line)
          lines.push(`${previous.records.has(key) ? "~" : "+"} ${line}`);
      if (!lines.length) lines.push("(no changes)");
    }
    // With a diff the reader still needs to know what can be operated now.
    let controls;
    if (diff && options.controls) {
      const usable = [...observationRecords(data, { mode, rootRef, compact: true }).values()]
        .filter((line) => /^\[[^\]]+\] (textbox|searchbox|button|checkbox|radio|combobox|switch|menuitem|tab|slider|spinbutton)\b/.test(line));
      const links = data.nodes.filter((n) => n.role === "link").length;
      const shown = textPage(usable.join("\n"), 0, 6000);
      controls = shown.snapshot.trimEnd() + (shown.truncated ? "\n(more controls not listed: observe to see them all)" : "") +
        (links ? `\n(${links} links on the page; new or changed ones are listed above)` : "");
    }
    const text = lines.join("\n"),
      page = textPage(text, 0, maxLength);
    if (!page.truncated)
      saveBaseline(baselineKey, { url: data.url, records, capturedAt });
    const warnings = [...data.warnings];
    if (data.background)
      warnings.push({
        code: "background_tab",
        message:
          "Background pages may defer rendering. Focus explicitly if content does not advance.",
      });
    if (data.readyState === "loading")
      warnings.push({
        code: "page_loading",
        message:
          "Document is still loading; wait for the expected content before reading it as complete.",
      });
    const observationId = `obs_${crypto.randomUUID()}`;
    const meta = {
      ok: true,
      url: data.url,
      title: data.title,
      viewport: data.viewport,
      readyState: data.readyState,
      background: data.background,
      diff,
      frames: data.frames,
      warnings,
      capturedAt,
      totalCharacters: text.length,
      ...(controls !== undefined ? { controls } : {}),
      scope: rootRef || (options.mode === "read" && data.nodes.some((n) => n.role === "main" && n.frameId === data.frames[0]?.id) ? "main" : "page"),
    };
    if (page.truncated && text.length <= 4_000_000) {
      while (st.documents.size >= 3)
        st.documents.delete(st.documents.keys().next().value);
      st.documents.set(observationId, {
        meta,
        text,
        records,
        baselineKey,
        seenThrough: page.end,
      });
    } else if (page.truncated)
      warnings.push({
        code: "observation_too_large",
        message:
          "Read a smaller subtree using target; the page exceeds the continuation cache limit.",
      });
    const etag = fnv1aHex(JSON.stringify([data.url, data.title, data.viewport, data.readyState, isCompact, text]));
    const notModified = !!options.ifNoneMatch && options.ifNoneMatch === etag;
    const result = {
      ...meta,
      ...(notModified ? { snapshot: "", end: 0, truncated: false, notModified: true } : page),
      etag,
      observationId,
      nextCursor:
        !notModified && page.truncated && st.documents.has(observationId)
          ? `${observationId}:${page.end}`
          : null,
      ...(options.includeNodes ? { nodes: data.nodes } : {}),
    };
    if (mode !== "screenshot" && mode !== "both" && !options.includeNodes) {
      if (st.observeCache.size >= 20 && !st.observeCache.has(cacheKey)) {
        st.observeCache.delete(st.observeCache.keys().next().value);
      }
      st.observeCache.set(cacheKey, {
        generation,
        capturedAt,
        etag,
        result: { ...meta, ...page, etag, observationId, nextCursor: page.truncated && st.documents.has(observationId) ? `${observationId}:${page.end}` : null },
      });
    }
    if (mode === "both")
      result.screenshot = await screenshot(tabId, options);
    return result;
  }
  const NODE_ERROR_MESSAGES = {
    element_not_visible: "Target is not visible",
    element_disabled: "Target is disabled",
    element_obscured: "Target is covered by another element",
    checked_state_mismatch: "Control did not reach requested checked state",
  };
  async function nodeCall(tabId, node, operation, args = {}) {
    let objectId;
    try {
      objectId = (
        await cdp(
          tabId,
          "DOM.resolveNode",
          { backendNodeId: node.backendId },
          node.sessionId,
        )
      ).object.objectId;
      const result = await cdp(
        tabId,
        "Runtime.callFunctionOn",
        {
          objectId,
          functionDeclaration: NODE_FUNCTION,
          arguments: [{ value: operation }, { value: args }],
          returnByValue: true,
        },
        node.sessionId,
      );
      if (result.exceptionDetails)
        fail(
          "element_action_failed",
          result.exceptionDetails.exception?.description ||
            result.exceptionDetails.text ||
            "Element action failed",
          422,
        );
      const value = result.result?.value;
      if (value?.error)
        fail(value.error, NODE_ERROR_MESSAGES[value.error] || value.error, 409);
      return value;
    } catch (error) {
      if (error.code) throw error;
      fail(
        "stale_ref",
        "Element no longer exists; observe the page again",
        409,
      );
    } finally {
      if (objectId)
        void cdp(
          tabId,
          "Runtime.releaseObject",
          { objectId },
          node.sessionId,
        ).catch(() => {});
    }
  }
  function mainFrameCssSelector(target) {
    if (typeof target === "string") {
      return target.startsWith("e") && /^e[\w]+_\d+$/.test(target) ? null : target;
    }
    if (
      target &&
      typeof target === "object" &&
      typeof target.selector === "string" &&
      !target.frameId &&
      !target.ref &&
      !target.role &&
      target.name === undefined &&
      !target.scope
    ) {
      return target.selector;
    }
    return null;
  }
  async function selectorCall(tabId, selector, operation, args = {}) {
    const expr = `(() => {
      const fn = ${NODE_FUNCTION};
      const found = [];
      const walk = root => {
        found.push(...root.querySelectorAll(${JSON.stringify(selector)}));
        for (const el of root.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot);
      };
      try { walk(document); } catch (err) { return { __selectorError: err.message || String(err) }; }
      if (found.length !== 1) return { __selectorError: 'Expected one element; found ' + found.length };
      return fn.call(found[0], ${JSON.stringify(operation)}, ${JSON.stringify(args)});
    })()`;
    const r = await cdp(tabId, "Runtime.evaluate", {
      expression: expr,
      returnByValue: true,
    });
    if (r.exceptionDetails)
      fail(
        "element_action_failed",
        r.exceptionDetails.exception?.description ||
          r.exceptionDetails.text ||
          "Element action failed",
        422,
      );
    const value = r.result?.value;
    if (value?.__selectorError) fail("invalid_target", value.__selectorError, 409);
    if (value?.error)
      fail(value.error, NODE_ERROR_MESSAGES[value.error] || value.error, 409);
    return value;
  }
  // Settles at the main document's next change, or within a second. Only a hint
  // to look again sooner: callers keep polling for what it cannot see (iframes,
  // shadow roots, style sheets).
  const pageChanged = (tabId) => evaluate(tabId, `new Promise(resolve=>{const observer=new MutationObserver(()=>done()),timer=setTimeout(()=>done(),1000),done=()=>{observer.disconnect();clearTimeout(timer);resolve()};observer.observe(document,{subtree:true,childList:true,attributes:true,characterData:true})})`).catch(() => {});
  async function waitForCssSelector(tabId, selector, stateName, timeoutMs) {
    const expr = `new Promise((resolve) => {
      const sel = ${JSON.stringify(selector)};
      const stateName = ${JSON.stringify(stateName)};
      const deadline = Date.now() + ${timeoutMs};
      const check = () => {
        const found = [];
        const walk = root => {
          found.push(...root.querySelectorAll(sel));
          for (const el of root.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot);
        };
        try { walk(document); } catch (err) { return { error: 'invalid_target', message: err.message || String(err) }; }
        if (found.length === 0) {
          if (stateName === 'hidden' || stateName === 'detached') return { matched: true };
          return null;
        }
        if (found.length > 1) return { error: 'invalid_target', message: 'Expected one element; found ' + found.length };
        const el = found[0];
        if (stateName === 'attached') return { matched: true };
        if (stateName === 'detached') return null;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        const visible = r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden';
        const enabled = !el.matches(':disabled') && !el.closest('[aria-disabled="true"]');
        if (stateName === 'visible' && visible) return { matched: true };
        if (stateName === 'enabled' && visible && enabled) return { matched: true };
        if (stateName === 'hidden' && !visible) return { matched: true };
        return null;
      };
      const immediate = check();
      if (immediate) return resolve(immediate);
      let done = false;
      let obs, iv, timer;
      const finish = (res) => {
        if (done) return;
        done = true;
        if (obs) obs.disconnect();
        if (iv) clearInterval(iv);
        if (timer) clearTimeout(timer);
        resolve(res);
      };
      const probe = () => {
        const r = check();
        if (r) finish(r);
        else if (Date.now() >= deadline) finish({ timeout: true });
      };
      if (document.documentElement) {
        obs = new MutationObserver(probe);
        obs.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
      }
      iv = setInterval(probe, 40);
      timer = setTimeout(() => finish({ timeout: true }), Math.max(1, deadline - Date.now()));
    })`;
    const r = await cdp(tabId, "Runtime.evaluate", {
      expression: expr,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails)
      fail(
        "evaluation_failed",
        r.exceptionDetails.text || "Wait evaluation failed",
        422,
      );
    const v = r.result?.value;
    if (v?.error) fail(v.error, v.message || v.error, 409);
    if (v?.matched) return { matched: true };
    fail("wait_timeout", "Target did not reach the requested state", 408);
  }
  function checkMatches(matches) {
    if (!matches.length)
      fail("element_not_found", "No matching accessible element", 404);
    if (matches.length !== 1)
      fail(
        "ambiguous_target",
        `Target matches ${matches.length} elements; use a ref, scope, or frameId`,
        409,
      );
  }
  async function resolveNode(tabId, target, depth = 0) {
    if (depth > 5) fail("invalid_target", "Scope nesting is too deep");
    if (typeof target === "string")
      target =
        target.startsWith("e") && /^e[\w]+_\d+$/.test(target)
          ? { ref: target }
          : { selector: target };
    if (!target || typeof target !== "object")
      fail("invalid_target", "Use a ref, selector, or role/name target");
    if (target.scope && !(target.role || target.name))
      fail("invalid_target", "scope requires a role/name target");
    const st = state(tabId);
    if (target.ref) {
      const node = st.refs.get(target.ref);
      if (!node)
        fail(
          "stale_ref",
          "Unknown or expired reference; observe the page again",
          409,
        );
      return node;
    }
    if (target.role || target.name) {
      const named = (n) =>
        (!target.frameId || n.frameId === target.frameId) &&
        (target.name === undefined ||
          (target.exact === false ? n.name.includes(target.name) : n.name === target.name));
      if (typeof target.role === "string" && !target.scope) {
        const matches = (await findByRole(tabId, target.role)).filter(named);
        checkMatches(matches);
        return matches[0].node;
      }
      const scope = target.scope
        ? await resolveNode(tabId, target.scope, depth + 1)
        : null;
      const data = await tree(tabId);
      const matches = data.nodes.filter(
        (n) =>
          n.ref &&
          named(n) &&
          (!scope ||
            (
              st.ancestors.get(
                `${n.frameId}:${st.refs.get(n.ref)?.backendId}`,
              ) || []
            ).includes(
              `${scope.frameId || data.frames[0]?.id}:${scope.backendId}`,
            )) &&
          (!target.role || n.role === target.role),
      );
      checkMatches(matches);
      return st.refs.get(matches[0].ref);
    }
    if (typeof target.selector !== "string")
      fail("invalid_target", "selector is required");
    let contextId, sessionId;
    if (target.frameId) {
      try {
        contextId = (
          await cdp(tabId, "Page.createIsolatedWorld", {
            frameId: target.frameId,
            worldName: "browser-relay-locator",
          })
        ).executionContextId;
      } catch {
        sessionId = await frameSession(tabId, target.frameId);
        contextId = (
          await cdp(
            tabId,
            "Page.createIsolatedWorld",
            { frameId: target.frameId, worldName: "browser-relay-locator" },
            sessionId,
          )
        ).executionContextId;
      }
    }
    const expression = `(() => { const found=[]; const walk=root=>{found.push(...root.querySelectorAll(${JSON.stringify(target.selector)}));for(const el of root.querySelectorAll('*'))if(el.shadowRoot)walk(el.shadowRoot);};walk(document);if(found.length!==1)throw new Error('Expected one element; found '+found.length);return found[0];})()`;
    const r = await cdp(
      tabId,
      "Runtime.evaluate",
      { expression, contextId },
      sessionId,
    );
    if (r.exceptionDetails)
      fail(
        "invalid_target",
        r.exceptionDetails.exception?.description || r.exceptionDetails.text,
        409,
      );
    try {
      const { node } = await cdp(
        tabId,
        "DOM.describeNode",
        { objectId: r.result.objectId },
        sessionId,
      );
      return {
        backendId: node.backendNodeId,
        frameId: target.frameId,
        sessionId,
      };
    } finally {
      if (r.result?.objectId)
        void cdp(
          tabId,
          "Runtime.releaseObject",
          { objectId: r.result.objectId },
          sessionId,
        ).catch(() => {});
    }
  }
  async function frameOffset(tabId, frameId, point, provesRouting = false) {
    const st = state(tabId);
    // The frame may have appeared since the page was last read. Without its
    // position a click would land on the main page at frame-relative coordinates.
    if (!st.frames?.some((f) => f.id === frameId)) await tree(tabId);
    let x = 0,
      y = 0,
      frame = st.frames.find((f) => f.id === frameId);
    if (!frame) fail("stale_ref", "Target frame no longer exists; observe the page again", 409);
    while (frame?.parentId) {
      const parent = st.frames.find((f) => f.id === frame.parentId);
      const owner = await cdp(
        tabId,
        "DOM.getFrameOwner",
        { frameId: frame.id },
        parent?.sessionId,
      );
      const rect = await nodeCall(
        tabId,
        { backendId: owner.backendNodeId, sessionId: parent?.sessionId },
        "prepare",
      );
      // A scroll can update DOM geometry before Chromium's compositor routes
      // pointer events to an iframe. Otherwise down/up may hit different frames.
      // Clicks prove the routing afterwards (pointerReachesFrame) instead.
      if (rect.scrolled && !rect.background && !provesRouting)
        await awaitPaint(tabId, parent?.sessionId);
      x += rect.x - rect.width / 2 + (rect.clientLeft || 0);
      y += rect.y - rect.height / 2 + (rect.clientTop || 0);
      if (point) {
        const hit = await nodeCall(
          tabId,
          { backendId: owner.backendNodeId, sessionId: parent?.sessionId },
          "hitTest",
          { x: point.x + x, y: point.y + y },
        );
        if (!rect.visible || !hit.hittable)
          fail(
            "element_obscured",
            "Target iframe is clipped or covered at the action point",
            409,
          );
      }
      frame = parent;
    }
    return { x, y };
  }
  async function screenshot(tabId, options = {}) {
    const meta = await evaluate(tabId, metadataExpression);
    let clip = options.clip;
    if (options.fullPage) {
      const metrics = await cdp(tabId, "Page.getLayoutMetrics");
      const size = metrics.cssContentSize || metrics.contentSize;
      clip = {
        x: 0,
        y: 0,
        width: Math.ceil(size.width),
        height: Math.ceil(size.height),
        scale: 1,
      };
    }
    if (clip) {
      for (const k of ["x", "y", "width", "height"])
        if (
          !Number.isFinite(clip[k]) ||
          clip[k] < (k === "x" || k === "y" ? 0 : 1)
        )
          fail("invalid_clip", "Invalid screenshot clip");
      if (clip.width * clip.height > 40_000_000)
        fail(
          "screenshot_too_large",
          "Use a viewport screenshot or a smaller clip",
        );
      clip = { ...clip, scale: 1 };
    }
    const { data } = await cdp(tabId, "Page.captureScreenshot", {
      ...(options.slowPng ? { format: "png" } : FAST_PNG),
      captureBeyondViewport: !!clip,
      ...(clip ? { clip } : {}),
    });
    const bytes = atob(data.slice(0, 44)),
      uint = (i) =>
        bytes.charCodeAt(i) * 2 ** 24 +
        (bytes.charCodeAt(i + 1) << 16) +
        (bytes.charCodeAt(i + 2) << 8) +
        bytes.charCodeAt(i + 3);
    const width = uint(16),
      height = uint(20),
      screenshotId = `shot_${crypto.randomUUID()}`;
    const mapping = {
      scaleX: (clip?.width || meta.viewport.width) / width,
      scaleY: (clip?.height || meta.viewport.height) / height,
      offsetX: clip ? clip.x - meta.viewport.scrollX : 0,
      offsetY: clip ? clip.y - meta.viewport.scrollY : 0,
    };
    const shot = {
      ok: true,
      data,
      format: "png",
      width,
      height,
      screenshotId,
      viewport: meta.viewport,
      url: meta.url,
      fullPage: !!options.fullPage,
      imageToViewport: mapping,
    };
    const shots = state(tabId).shots;
    if (shots.size >= 5) shots.delete(shots.keys().next().value);
    shots.set(screenshotId, { ...shot, data: undefined });
    return shot;
  }
  async function point(tabId, action, { allowBackground = false, prefetchedMeta = null } = {}) {
    let { x, y } = action;
    if (!Number.isFinite(x) || !Number.isFinite(y))
      fail("invalid_coordinates", "Finite x and y are required");
    let meta = null;
    if (action.screenshotId) {
      const shot = state(tabId).shots.get(action.screenshotId);
      if (!shot)
        fail("stale_screenshot", "Screenshot expired; capture a new one", 409);
      meta = await evaluate(tabId, metadataExpression);
      if (
        meta.url !== shot.url ||
        JSON.stringify(meta.viewport) !== JSON.stringify(shot.viewport)
      )
        fail(
          "stale_screenshot",
          "Viewport changed; capture a new screenshot",
          409,
        );
      if (x < 0 || y < 0 || x >= shot.width || y >= shot.height)
        fail("invalid_coordinates", "Point is outside screenshot");
      x = x * shot.imageToViewport.scaleX + shot.imageToViewport.offsetX;
      y = y * shot.imageToViewport.scaleY + shot.imageToViewport.offsetY;
    }
    if (!meta) meta = prefetchedMeta || (await evaluate(tabId, metadataExpression));
    if (x < 0 || y < 0 || x >= meta.viewport.width || y >= meta.viewport.height)
      fail(
        "invalid_coordinates",
        "Point is outside current viewport; scroll first",
      );
    if (meta.background && !allowBackground) {
      if (action.allowFocus && focusTab) await focusTab(tabId);
      else
        fail(
          "needs_foreground",
          "Visual input requires a visible tab; use a semantic target in the background. Only focus when the user has requested foreground operation",
          409,
        );
    }
    return { x, y };
  }
  // Chromium drops a click aimed at an iframe it cannot route input to yet (one
  // that has just loaded or moved), without any error. Instead of waiting a
  // fixed number of frames and hoping, listen inside the frame and move the
  // pointer until the frame sees it at the target's own position: right frame,
  // current geometry. Moves are safe to repeat, presses are not. False when no
  // proof arrived, e.g. because the page swallows pointer events.
  async function pointerReachesFrame(tabId, node, local, at, signal) {
    let objectId;
    try {
      ({ object: { objectId } } = await cdp(tabId, "DOM.resolveNode", { backendNodeId: node.backendId }, node.sessionId));
      let reached = false;
      const seen = cdp(tabId, "Runtime.callFunctionOn", {
        objectId, awaitPromise: true, returnByValue: true, arguments: [{ value: local.x }, { value: local.y }],
        functionDeclaration: `function(x,y){const view=this.ownerDocument.defaultView,types=['pointermove','mousemove','pointerover','mouseover'];return new Promise(resolve=>{const done=value=>{for(const t of types)view.removeEventListener(t,on,true);clearTimeout(timer);resolve(value)};const on=event=>{if(event.isTrusted&&Math.abs(event.clientX-x)<2&&Math.abs(event.clientY-y)<2)done(true)};const timer=setTimeout(done,400,false);for(const t of types)view.addEventListener(t,on,true)})}`,
      }, node.sessionId).then((r) => { reached = r.result?.value === true; }, () => {});
      for (let i = 0; i < 8 && !reached; i++) {
        checkCancelled(signal);
        // A pointer that is already there produces no event, so step off by a
        // pixel. The reply comes with the next frame, which paces the retries.
        const moved = cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x + (i % 2), y: at.y }).catch(() => {});
        await Promise.race([seen, moved.then(() => pause(3, signal)), pause(50, signal)]);
      }
      return reached;
    } catch (error) {
      if (error.code === "task_cancelled") throw error;
      return false;
    } finally {
      if (objectId) void cdp(tabId, "Runtime.releaseObject", { objectId }, node.sessionId).catch(() => {});
    }
  }
  async function key(tabId, combo) {
    const aliases = {
      Return: "Enter",
      Esc: "Escape",
      Up: "ArrowUp",
      Down: "ArrowDown",
      Left: "ArrowLeft",
      Right: "ArrowRight",
      space: " ",
    };
    const parts = combo.split("+"),
      last = parts.pop(),
      k = aliases[last] || last;
    let modifiers = 0;
    for (const part of parts) {
      const m = {
        Control: 2,
        Ctrl: 2,
        Alt: 1,
        Shift: 8,
        Meta: 4,
        Command: 4,
        super: 4,
      }[part];
      if (!m) fail("invalid_key", `Unknown modifier ${part}`);
      modifiers |= m;
    }
    const virtual = {
      Enter: 13,
      Tab: 9,
      Escape: 27,
      Backspace: 8,
      Delete: 46,
      ArrowLeft: 37,
      ArrowUp: 38,
      ArrowRight: 39,
      ArrowDown: 40,
      Home: 36,
      End: 35,
      PageUp: 33,
      PageDown: 34,
      " ": 32,
    };
    if (k.length !== 1 && !virtual[k])
      fail("invalid_key", `Unsupported key ${k}`);
    const vk = virtual[k] || k.toUpperCase().charCodeAt(0),
      base = {
        key: k,
        modifiers,
        windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk,
      };
    const down = {
      type: "keyDown",
      ...base,
      ...(!modifiers && (k.length === 1 || k === "Enter")
        ? { text: k === "Enter" ? "\r" : k }
        : {}),
    };
    // Pipelined keyDown/keyUp is opt-in (fastPath); the default waits for each.
    if (pipelined.has(tabId))
      await Promise.all([
        cdp(tabId, "Input.dispatchKeyEvent", down),
        cdp(tabId, "Input.dispatchKeyEvent", { type: "keyUp", ...base }),
      ]);
    else {
      await cdp(tabId, "Input.dispatchKeyEvent", down);
      await cdp(tabId, "Input.dispatchKeyEvent", { type: "keyUp", ...base });
    }
  }
  // Page facts for "repeat": installs, then reads, a guard that records native
  // dialogs (answering them with "cancel") and navigations that have started.
  const repeatProbe = `(() => {
    const w = window;
    if (!w.__brRepeat) {
      const g = w.__brRepeat = { dialogs: 0, leaving: false, saved: {} };
      for (const [name, answer] of [["alert", undefined], ["confirm", false], ["prompt", null]]) {
        g.saved[name] = w[name];
        w[name] = () => { g.dialogs++; return answer; };
      }
      g.onLeave = () => { g.leaving = true; setTimeout(() => { g.leaving = false; }, 3000); };
      w.addEventListener("beforeunload", g.onLeave);
    }
    const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
    const all = (css) => [...document.querySelectorAll(css)].filter(shown);
    const roles = ["button","link","checkbox","radio","switch","tab","menuitem","combobox","listbox","option","slider","textbox","searchbox","spinbutton"];
    const kinds = new Set(all("a[href],button,input,select,textarea,summary,[contenteditable=true]," + roles.map((r) => "[role=" + r + "]").join(","))
      .map((el) => el.getAttribute("role") || el.localName + (el.localName === "input" ? ":" + el.type : "")));
    const text = document.body?.innerText || "";
    let hash = 0;
    for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
    const active = document.activeElement;
    return {
      href: location.href,
      ready: document.readyState === "complete",
      leaving: w.__brRepeat.leaving,
      native: w.__brRepeat.dialogs,
      dialogs: all('dialog[open],[role=dialog],[role=alertdialog],[aria-modal="true"]').length,
      kinds: [...kinds],
      signature: [location.href, hash, Math.round(scrollY), document.getElementsByTagName("*").length, active?.localName, active?.id].join("|"),
    };
  })()`;
  const repeatCleanup = `(() => {
    const g = window.__brRepeat;
    if (!g) return;
    Object.assign(window, g.saved);
    window.removeEventListener("beforeunload", g.onLeave);
    delete window.__brRepeat;
  })()`;
  async function repeatTargetState(tabId, target) {
    try {
      const details = await nodeCall(tabId, await resolveNode(tabId, target), "inspect");
      return { found: true, visible: details.visible, enabled: details.enabled };
    } catch (error) {
      if (error.code === "ambiguous_target") return { found: true, visible: true, enabled: true, ambiguous: true };
      if (["element_not_found", "stale_ref"].includes(error.code)) return { found: false, visible: false };
      throw error;
    }
  }
  // Waits until the page has changed from `before` and then stayed still.
  // Returns the last probe; `changed` is false if nothing happened in time.
  async function repeatSettle(tabId, before, deadline, signal) {
    const started = Date.now();
    let last, previous, still = 0, changed = false;
    while (true) {
      checkCancelled(signal);
      try {
        last = await evaluate(tabId, repeatProbe);
      } catch (error) {
        if (error.code === "task_cancelled") throw error;
        last = undefined; // the document is being replaced
      }
      if (last) {
        changed ||= last.signature !== before.signature;
        still = last.signature === previous && last.ready && !last.leaving ? still + 1 : 0;
        previous = last.signature;
        if (last.dialogs > before.dialogs || last.native > 0) return { ...last, changed: true };
        if (changed && still >= 4) return { ...last, changed };
        if (!changed && Date.now() - started > 2000) return { ...last, changed };
      }
      if (Date.now() >= deadline) return last && { ...last, changed, unsettled: true };
      await pause(50, signal);
    }
  }
  async function repeat(tabId, action, signal) {
    const { action: step, until } = action;
    const maxSteps = integer(action.maxSteps, 20, 1, 100);
    const deadline = Date.now() + integer(action.timeoutMs, 15000, 1, 20000);
    let repeated = 0;
    const done = (stoppedBecause, extra) => ({ repeated, stoppedBecause, ...extra });
    const untilMet = async () =>
      !!until && (await repeatTargetState(tabId, until.target)).visible === ((until.state || "visible") === "visible");
    let before = await evaluate(tabId, repeatProbe);
    const origin = new URL(before.href).origin;
    const known = new Set(before.kinds);
    const onSite = (href) =>
      action.expectUrl !== undefined ? matchesUrlPattern(action.expectUrl, href) : new URL(href).origin === origin;
    try {
      if (!onSite(before.href)) return done("left_site", { url: before.href });
      while (true) {
        checkCancelled(signal);
        if (await untilMet()) return done("until");
        if (step.target) {
          const target = await repeatTargetState(tabId, step.target);
          if (!target.found) return done("gone");
          if (target.enabled === false) return done("disabled");
        }
        if (repeated >= maxSteps) return done("limit");
        if (Date.now() >= deadline) return done("timeout");
        // The page may have moved during those lookups: check the site again
        // immediately before dispatching.
        const href = await evaluate(tabId, "location.href");
        if (!onSite(href)) return done("left_site", { url: href });
        try {
          await perform(tabId, step, signal);
        } catch (error) {
          if (error.code === "task_cancelled") throw error;
          if (error.code === "element_disabled") return done("disabled");
          return done("action_failed", { error: { code: error.code, message: error.message } });
        }
        repeated++;
        const after = await repeatSettle(tabId, before, deadline, signal);
        if (!after) return done("timeout");
        if (!onSite(after.href)) return done("left_site", { url: after.href });
        if (after.native > 0 || after.dialogs > before.dialogs) return done("dialog", { native: after.native > 0 });
        if (await untilMet()) return done("until");
        if (after.unsettled) return done("timeout");
        if (!after.changed) return done("no_change");
        const added = after.kinds.filter((kind) => !known.has(kind));
        if (added.length && action.onNewControl !== "continue") return done("new_control", { controls: added });
        before = after;
      }
    } finally {
      // Raw send, like releaseInputs: a cancelled task must still give the
      // page its own dialog functions back.
      if (!withdrawn.has(tabId))
        await send(tabId, "Runtime.evaluate", { expression: repeatCleanup, returnByValue: true }).catch(() => {});
    }
  }
  async function perform(tabId, action, signal) {
    checkCancelled(signal);
    const type = action.type;
    if (type === "focus") {
      await focusTab(tabId);
      await awaitPaint(tabId);
      return { focused: true };
    }
    if (type === "navigate") {
      const before = await cdp(tabId, "Page.getFrameTree");
      const result = await cdp(tabId, "Page.navigate", { url: action.url });
      if (result.errorText) fail("navigation_failed", result.errorText, 422);
      invalidate(tabId);
      const deadline = Date.now() + (action.timeoutMs || 10000);
      while (result.loaderId && action.waitUntil !== "commit") {
        checkCancelled(signal);
        try {
          const frames = await cdp(tabId, "Page.getFrameTree");
          const meta = await evaluate(tabId, metadataExpression);
          if (
            frames.frameTree.frame.loaderId !==
              before.frameTree.frame.loaderId &&
            meta.readyState !== "loading"
          )
            break;
        } catch (error) {
          if (error.code === "task_cancelled") throw error;
        }
        if (Date.now() >= deadline)
          fail(
            "navigation_timeout",
            "Navigation started but document readiness timed out; inspect current state before continuing",
            408,
          );
        await pause(15, signal);
      }
      return { navigated: true, waitUntil: action.waitUntil || "interactive" };
    }
    if (type === "repeat") return repeat(tabId, action, signal);
    if (type === "key") {
      await key(tabId, action.key);
      return { pressed: true };
    }
    if (type === "assert") {
      if (typeof action.expression === "string") {
        // A verification must produce the boolean true (promises are
        // awaited); truthy objects, strings or numbers do not confirm anything.
        const val = await evaluate(tabId, action.expression);
        if (val !== true)
          fail("assertion_failed", action.message || `Assertion expression must return true; got a value of type ${val === null ? "null" : typeof val}`, 409);
        return { asserted: true, value: true };
      }
      const css = mainFrameCssSelector(action.target);
      if (!css) fail("invalid_target", "assert requires a CSS selector target or expression");
      const expr = `(() => {
        const found = [];
        const walk = root => {
          found.push(...root.querySelectorAll(${JSON.stringify(css)}));
          for (const el of root.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot);
        };
        try { walk(document); } catch (err) { return { error: 'invalid_target', message: err.message || String(err) }; }
        const count = found.length;
        if (${action.count !== undefined} && count !== ${Number(action.count || 0)})
          return { error: 'assertion_failed', message: 'Expected count ' + ${Number(action.count || 0)} + ', got ' + count };
        if (count === 0) return { error: 'assertion_failed', message: 'No element matched ' + ${JSON.stringify(css)} };
        const el = found[0];
        const text = (el.innerText ?? el.textContent ?? '').trim();
        if (${action.textEquals !== undefined} && text !== ${JSON.stringify(action.textEquals ?? "")})
          return { error: 'assertion_failed', message: 'Expected text ' + ${JSON.stringify(action.textEquals ?? "")} + ', got ' + text };
        if (${action.textIncludes !== undefined} && !text.includes(${JSON.stringify(action.textIncludes ?? "")}))
          return { error: 'assertion_failed', message: 'Expected text to include ' + ${JSON.stringify(action.textIncludes ?? "")} + ', got ' + text };
        if (${action.attr !== undefined}) {
          const av = el.getAttribute(${JSON.stringify(action.attr ?? "")});
          if (av === null) return { error: 'assertion_failed', message: 'Missing attribute ' + ${JSON.stringify(action.attr ?? "")} };
          if (${action.attrValue !== undefined} && av !== ${JSON.stringify(action.attrValue ?? "")})
            return { error: 'assertion_failed', message: 'Expected attr ' + ${JSON.stringify(action.attrValue ?? "")} + ', got ' + av };
        }
        return { asserted: true, count, text: text.slice(0, 200) };
      })()`;
      const res = await evaluate(tabId, expr);
      if (res?.error) fail(res.error, action.message || res.message || res.error, 409);
      return res;
    }
    if (type === "wait") {
      const timeoutMs = integer(action.timeoutMs, 5000, 1, 20000),
        stateName = action.state || "visible";
      const fastCss = mainFrameCssSelector(action.target);
      if (fastCss) {
        return await waitForCssSelector(tabId, fastCss, stateName, timeoutMs);
      }
      const deadline = Date.now() + timeoutMs;
      let pollMs = 15, changed;
      do {
        checkCancelled(signal);
        const started = Date.now();
        // Listening starts before the look, so no change falls between them.
        changed ||= pageChanged(tabId).then(() => { changed = null; });
        try {
          const node = await resolveNode(tabId, action.target),
            details = await nodeCall(tabId, node, "inspect");
          if (
            stateName === "attached" ||
            (stateName === "visible" && details.visible) ||
            (stateName === "enabled" && details.visible && details.enabled) ||
            (stateName === "hidden" && !details.visible)
          )
            return { matched: true };
        } catch (error) {
          if (
            ["hidden", "detached"].includes(stateName) &&
            ["element_not_found", "stale_ref"].includes(error.code)
          )
            return { matched: true };
          // CSS missing nodes are distinct from invalid/ambiguous selectors.
          if (
            error.code === "invalid_target" &&
            /found 0\b/.test(error.message)
          ) {
            if (["hidden", "detached"].includes(stateName))
              return { matched: true };
          } else if (!["element_not_found", "stale_ref"].includes(error.code))
            throw error;
        }
        if (Date.now() >= deadline) break;
        // Look again as soon as the page changes, but on a page that never stops
        // changing spend at most half the time looking.
        const rest = Math.min(pollMs, deadline - Date.now()), breather = Math.min(rest, Date.now() - started);
        await pause(breather, signal);
        await Promise.race([changed, pause(rest - breather, signal)]);
        pollMs = Math.min(50, pollMs + 10);
      } while (true);
      fail("wait_timeout", "Target did not reach the requested state", 408);
    }
    const directCss = action.target ? mainFrameCssSelector(action.target) : null;
    // Fused fast-path for main-frame CSS selector & ref targets without stability wait
    const canFuseImmediate =
      action.target &&
      !action.timeoutMs &&
      ["fill", "type", "select", "check", "click"].includes(type);
    let node, rect, targetOffset;
    let fusedDone = null;
    if (action.target) {
      const deadline = Date.now() + (action.timeoutMs || 0);
      let previousRect;
      for (;;) {
        checkCancelled(signal);
        try {
          if (directCss) {
            if (canFuseImmediate && (type === "fill" || type === "type")) {
              rect = await selectorCall(tabId, directCss, "prepare_focus", {
                clear: type === "fill" || action.clear === true,
              });
              fusedDone = "focus";
            } else if (canFuseImmediate && type === "select") {
              rect = await selectorCall(tabId, directCss, "prepare_select", action);
              fusedDone = "select";
            } else if (canFuseImmediate && type === "check") {
              rect = await selectorCall(tabId, directCss, "prepare_check", {
                checked: action.checked,
                button: action.button,
              });
              fusedDone = "check";
            } else if (canFuseImmediate && type === "click") {
              rect = await selectorCall(tabId, directCss, "prepare_click", {
                button: action.button,
              });
              fusedDone = "click";
            } else {
              rect = await selectorCall(tabId, directCss, "prepare");
            }
            node = { selector: directCss };
          } else {
            node = await resolveNode(tabId, action.target);
            const isMainFrame = !node.frameId || node.frameId === state(tabId).frames?.[0]?.id;
            if (canFuseImmediate && isMainFrame && (type === "fill" || type === "type")) {
              rect = await nodeCall(tabId, node, "prepare_focus", {
                clear: type === "fill" || action.clear === true,
              });
              fusedDone = "focus";
            } else if (canFuseImmediate && isMainFrame && type === "select") {
              rect = await nodeCall(tabId, node, "prepare_select", action);
              fusedDone = "select";
            } else if (canFuseImmediate && isMainFrame && type === "check") {
              rect = await nodeCall(tabId, node, "prepare_check", {
                checked: action.checked,
                button: action.button,
              });
              fusedDone = "check";
            } else if (canFuseImmediate && isMainFrame && type === "click") {
              rect = await nodeCall(tabId, node, "prepare_click", {
                button: action.button,
              });
              fusedDone = "click";
            } else {
              rect = await nodeCall(tabId, node, "prepare");
            }
          }
          if (!rect.visible)
            fail("element_not_visible", "Target is not visible", 409);
          if (rect.disabled)
            fail("element_disabled", "Target is disabled", 409);
          if (rect.obscured && type !== "scroll")
            fail(
              "element_obscured",
              "Target is covered by another element",
              409,
            );
          if (type !== "scroll")
            targetOffset = node.frameId
              ? await frameOffset(tabId, node.frameId, rect, ["click", "double_click", "check"].includes(type))
              : { x: 0, y: 0 };
          if (
            action.timeoutMs &&
            ["click", "double_click", "hover", "drag", "check"].includes(type)
          ) {
            const position = [
              rect.x + targetOffset.x,
              rect.y + targetOffset.y,
              rect.width,
              rect.height,
            ];
            if (
              !previousRect ||
              position.some((n, i) => Math.abs(n - previousRect[i]) > 0.5)
            ) {
              previousRect = position;
              fail("element_unstable", "Target is still moving", 409);
            }
          }
          break;
        } catch (error) {
          fusedDone = null;
          const retryable =
            [
              "element_not_found",
              "element_not_visible",
              "element_disabled",
              "element_obscured",
              "element_unstable",
            ].includes(error.code) ||
            (error.code === "invalid_target" &&
              /found 0\b/.test(error.message));
          if (!retryable || Date.now() >= deadline) throw error;
          if (error.code !== "element_unstable") previousRect = undefined;
          await pause(Math.min(25, deadline - Date.now()), signal);
        }
      }
      checkCancelled(signal);
    }
    const callTarget = (op, args = {}) =>
      node?.selector
        ? selectorCall(tabId, node.selector, op, args)
        : nodeCall(tabId, node, op, args);
    if (["fill", "type"].includes(type)) {
      if (node && fusedDone !== "focus")
        await callTarget("focus", {
          clear: type === "fill" || action.clear === true,
        });
      else if (!node && type === "fill")
        fail("invalid_target", "fill requires an editable target");
      if (action.text === "") {
        if (node && (type === "fill" || action.clear))
          await key(tabId, "Backspace");
      } else await cdp(tabId, "Input.insertText", { text: action.text });
      if (action.submit) await key(tabId, "Enter");
      return { typed: true };
    }
    if (type === "select") {
      if (!node) fail("invalid_target", `${type} requires a target`);
      if (fusedDone === "select") return { selected: rect.selected };
      return callTarget(type, action);
    }
    if (type === "check") {
      if (!node) fail("invalid_target", "check requires a target");
      if (fusedDone === "check") {
        if (rect.alreadyMatched) return { checked: action.checked, changed: false };
        if (rect.domClicked) return { checked: rect.checkState.checked, changed: true, strategy: "dom" };
      } else {
        const current = await callTarget("checkState");
        if (current.checked === action.checked)
          return { checked: action.checked, changed: false };
        if (current.radio && !action.checked)
          fail(
            "not_checkable",
            "Radio controls cannot be unchecked directly",
            409,
          );
      }
    }
    if (type === "scroll") {
      const before = await evaluate(tabId, metadataExpression);
      const beforeText = action.waitForChange
        ? await evaluate(
            tabId,
            "(document.querySelector('main')||document.body).innerText",
          )
        : undefined;
      let settled;
      if (node) await callTarget("scroll", action);
      else if (before.background) {
        const at = await point(tabId, action, { allowBackground: true, prefetchedMeta: before });
        const result = await evaluate(tabId, `(${scrollAtPoint.toString()})(${JSON.stringify({ ...at, deltaX: action.deltaX || 0, deltaY: action.deltaY || 0 })})`);
        if (result?.error)
          fail(result.error, "Use a target with frameId to scroll inside a background iframe", 409);
      } else {
        // The user may switch tabs during preparation; never reactivate it.
        const at = await point(tabId, { ...action, allowFocus: false }, { prefetchedMeta: before });
        await cdp(tabId, "Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x: at.x,
          y: at.y,
          deltaX: action.deltaX || 0,
          deltaY: action.deltaY || 0,
        });
        settled = await awaitScrollSettled(tabId, before);
      }
      if (!settled) await awaitPaint(tabId);
      let contentChanged;
      if (action.waitForChange) {
        const deadline = Date.now() + (action.timeoutMs || 1500);
        do {
          contentChanged =
            (await evaluate(
              tabId,
              "(document.querySelector('main')||document.body).innerText",
            )) !== beforeText;
          if (contentChanged || Date.now() >= deadline) break;
          await pause(50, signal);
        } while (true);
      }
      const after =
        settled && contentChanged === undefined
          ? settled
          : await evaluate(tabId, metadataExpression);
      return {
        scrolled: true,
        strategy: node || before.background ? "dom" : "wheel",
        viewportMoved:
          before.viewport.scrollY !== after.viewport.scrollY ||
          before.viewport.scrollX !== after.viewport.scrollX,
        ...(contentChanged === undefined ? {} : { contentChanged }),
        ...(contentChanged === false
          ? {
              warning:
                before.background
                  ? "No text change observed; background rendering may be deferred or the feed may be at its end. Do not count this as new content."
                  : "No text change observed; the feed may be unchanged or at its end. Do not count this as new content.",
            }
          : {}),
      };
    }
    if (fusedDone === "click" && rect.domClicked) {
      return { clicked: true, strategy: "dom" };
    }
    if (
      node &&
      rect.background &&
      ["click", "check"].includes(type) &&
      (!action.button || action.button === "left")
    ) {
      if (await callTarget("click")) {
        if (type === "check") {
          const after = await callTarget("checkState");
          if (after.checked !== action.checked)
            fail(
              "checked_state_mismatch",
              "Control did not reach requested checked state",
              409,
            );
          return { checked: after.checked, changed: true, strategy: "dom" };
        }
        return { clicked: true, strategy: "dom" };
      }
    }
    const offset = node
      ? targetOffset || (node.frameId ? await frameOffset(tabId, node.frameId, rect) : { x: 0, y: 0 })
      : { x: 0, y: 0 };
    const prefetchedMeta =
      node && rect?.viewport && !node.frameId
        ? { viewport: rect.viewport, background: rect.background }
        : null;
    const at = await point(
      tabId,
      node
        ? {
            ...action,
            x: rect.x + offset.x,
            y: rect.y + offset.y,
            screenshotId: undefined,
          }
        : action,
      { prefetchedMeta },
    );
    if (type === "move" || type === "hover") {
      await cdp(tabId, "Input.dispatchMouseEvent", {
        type: "mouseMoved",
        ...at,
      });
      return { moved: true };
    }
    const button = action.button || "left",
      clickCount = type === "double_click" ? 2 : 1;
    if (type === "drag") {
      await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
      const path = action.path || [action.to],
        end = await point(tabId, {
          ...path.at(-1),
          screenshotId: action.screenshotId,
          allowFocus: action.allowFocus,
        });
      let current = at,
        pressed = false;
      try {
        await cdp(tabId, "Input.dispatchMouseEvent", {
          type: "mousePressed",
          ...at,
          button: "left",
          buttons: 1,
          clickCount: 1,
        });
        pressed = true;
        for (const dest of path) {
          const goal = await point(tabId, {
            ...dest,
            screenshotId: action.screenshotId,
            allowFocus: action.allowFocus,
          });
          const from = current;
          for (let i = 1; i <= 8; i++) {
            checkCancelled(signal);
            current = {
              x: from.x + ((goal.x - from.x) * i) / 8,
              y: from.y + ((goal.y - from.y) * i) / 8,
            };
            await cdp(tabId, "Input.dispatchMouseEvent", {
              type: "mouseMoved",
              ...current,
              button: "left",
              buttons: 1,
            });
          }
        }
      } finally {
        if (pressed)
          await cdp(tabId, "Input.dispatchMouseEvent", {
            type: "mouseReleased",
            ...current,
            button: "left",
            buttons: 0,
            clickCount: 1,
          });
      }
      return { dragged: true, end };
    }
    const isChildFrame = !!(
      node?.frameId &&
      state(tabId).frames?.[0]?.id &&
      node.frameId !== state(tabId).frames[0].id
    );
    if (isChildFrame || !pipelined.has(tabId)) {
      // Default: strictly sequential mouseMoved -> mousePressed -> mouseReleased.
      // Pipelined dispatch is opt-in (fastPath) and main-frame only. Child
      // iframes also need proof that Chromium routes input into the subframe;
      // without that proof, wait for frames before the click and hope.
      const routed = !isChildFrame || (await pointerReachesFrame(tabId, node, rect, at, signal));
      if (!routed) await awaitPaint(tabId);
      const moved = cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
      if (!routed) await moved;
      else moved.catch(() => {});
      for (let i = 1; i <= clickCount; i++) {
        await cdp(tabId, "Input.dispatchMouseEvent", {
          type: "mousePressed",
          ...at,
          button,
          clickCount: i,
        });
        await cdp(tabId, "Input.dispatchMouseEvent", {
          type: "mouseReleased",
          ...at,
          button,
          clickCount: i,
        });
      }
      await moved;
      // Another question than routing: has the frame shown what the click did?
      // It paints on its own schedule, so what is read next could miss it.
      if (isChildFrame) await awaitPaint(tabId);
    } else {
      const mouseOps = [
        cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", ...at }),
      ];
      for (let i = 1; i <= clickCount; i++) {
        mouseOps.push(
          cdp(tabId, "Input.dispatchMouseEvent", {
            type: "mousePressed",
            ...at,
            button,
            clickCount: i,
          }),
          cdp(tabId, "Input.dispatchMouseEvent", {
            type: "mouseReleased",
            ...at,
            button,
            clickCount: i,
          }),
        );
      }
      await Promise.all(mouseOps);
    }
    if (type === "check") {
      const after = await callTarget("checkState");
      if (after.checked !== action.checked)
        fail(
          "checked_state_mismatch",
          "Control did not reach requested checked state",
          409,
        );
      return { checked: after.checked, changed: true, strategy: "mouse" };
    }
    return { clicked: true, strategy: "mouse" };
  }
  function validate(actions) {
    if (!Array.isArray(actions) || !actions.length || actions.length > 100)
      fail("invalid_request", "actions must contain 1–100 operations");
    for (const action of actions) {
      if (!action || !ACTIONS.has(action.type))
        fail("invalid_action", `Unsupported action: ${action?.type}`);
      if (action.timeoutMs !== undefined)
        integer(action.timeoutMs, 0, 1, 20000);
      if (
        ["type", "fill"].includes(action.type) &&
        typeof action.text !== "string"
      )
        fail("invalid_action", "text is required");
      if (action.type === "key" && typeof action.key !== "string")
        fail("invalid_action", "key is required");
      if (action.type === "navigate") {
        let u;
        try {
          u = new URL(action.url);
        } catch {
          fail("invalid_url", "Invalid URL");
        }
        if (
          !["http:", "https:"].includes(u.protocol) &&
          action.url !== "about:blank"
        )
          fail(
            "invalid_url",
            "Only HTTP(S) and about:blank navigation is supported",
          );
      }
      if (
        action.type === "assert" &&
        !action.target &&
        typeof action.expression !== "string"
      )
        fail("invalid_action", "assert requires target or expression");
      if (
        action.type === "wait" &&
        !["attached", "visible", "hidden", "detached", "enabled"].includes(
          action.state || "visible",
        )
      )
        fail("invalid_action", "Invalid wait state");
      if (action.type === "repeat") {
        const step = action.action;
        if (!["click", "key", "scroll"].includes(step?.type))
          fail("invalid_action", "repeat requires action of type click, key or scroll");
        validate([step]);
        if (action.until && (!action.until.target || !["visible", "hidden"].includes(action.until.state || "visible")))
          fail("invalid_action", "until requires a target and state visible or hidden");
        for (const target of [step.target, action.until?.target])
          if (target && (target.ref || /^e[\w]+_\d+$/.test(target)))
            fail("invalid_action", "repeat targets must be role/name or selector: refs expire when the page changes");
        if (action.expectUrl !== undefined && urlPatternError(action.expectUrl))
          fail("invalid_action", urlPatternError(action.expectUrl));
        if (action.maxSteps !== undefined) integer(action.maxSteps, 0, 1, 100);
        if (![undefined, "stop", "continue"].includes(action.onNewControl))
          fail("invalid_action", "onNewControl must be stop or continue");
      }
      if (action.type === "check" && typeof action.checked !== "boolean")
        fail("invalid_action", "checked must be boolean");
      if (
        action.type === "select" &&
        typeof action.value !== "string" &&
        !(
          Array.isArray(action.value) &&
          action.value.every((v) => typeof v === "string")
        )
      )
        fail("invalid_action", "value must be a string or string array");
      if (action.button && !["left", "middle", "right"].includes(action.button))
        fail("invalid_action", "Invalid mouse button");
      if (
        action.type === "drag" &&
        !(
          action.to ||
          (Array.isArray(action.path) &&
            action.path.length &&
            action.path.length <= 100)
        )
      )
        fail("invalid_action", "drag requires to or a bounded path");
      for (const k of ["deltaX", "deltaY"])
        if (
          action[k] !== undefined &&
          (!Number.isFinite(action[k]) || Math.abs(action[k]) > 10000)
        )
          fail("invalid_action", "Scroll delta must be within ±10000");
    }
  }
  async function request(method, path, body = {}, transport = "local") {
    const startJob = (tabId, run, ...args) => {
      const job = queue.start(tabId, async (task, signal) => {
        const finish = onActivity(tabId);
        const abort = () => finish(true);
        signal.addEventListener('abort', abort, { once: true });
        withdrawn.delete(tabId);
        try { return await run(task, signal); }
        finally {
          signal.removeEventListener('abort', abort);
          finish(signal.aborted);
        }
      }, ...args);
      jobOrigins.set(job.id, transport);
      job.done.finally(() => jobOrigins.delete(job.id));
      return job;
    };
    const u = new URL(path, "http://relay.local"),
      p = u.pathname,
      options = method === "GET" ? Object.fromEntries(u.searchParams) : body;
    const sessionId = options.sessionId;
    if (sessionId) {
      if (typeof sessionId !== "string" || !/^[\w.-]{1,128}$/.test(sessionId))
        fail("invalid_session", "Invalid session id");
      if (!sessionOrigins.has(sessionId) && sessionOrigins.size >= 500)
        sessionOrigins.delete(sessionOrigins.keys().next().value);
      sessionOrigins.set(sessionId, transport);
    }
    const publicClaim = (c) => c && { ...c, tabId: publicTabId(c.tabId) };
    const own = (tabId) => {
      sessions.check(tabId, sessionId);
      if (sessionId) sessions.claim(tabId, sessionId);
    };
    if (method === "GET" && p === "/api/capabilities")
      return {
        ok: true,
        protocolVersion: PROTOCOL_VERSION,
        features: FEATURES,
        maxActions: 100,
        ...runtimeInfo(),
      };
    if (p === "/api/sessions") {
      if (method === "GET")
        return { ok: true, claims: sessions.list().map(publicClaim) };
      if (body.action === "heartbeat")
        return { ok: true, ...sessions.touch(sessionId) };
      if (body.action === "stop") {
        sessionOrigins.delete(sessionId);
        return {
          ok: true,
          released: sessions.stop(sessionId).map(publicClaim),
        };
      }
      fail("invalid_request", "Session action must be heartbeat or stop");
    }
    if (p === "/api/session/check") {
      sessions.check(await resolveTab(options.tabId), sessionId);
      return { ok: true };
    }
    if (
      ["/api/tabs/claim", "/api/tabs/release", "/api/tabs/handoff"].includes(
        p,
      ) &&
      method === "POST"
    ) {
      const tabId = await resolveTab(body.tabId);
      const claim = p.endsWith("/claim")
        ? sessions.claim(tabId, sessionId, { label: body.label })
        : p.endsWith("/release")
          ? sessions.release(tabId, sessionId)
          : sessions.handoff(tabId, sessionId, body.toSessionId);
      return { ok: true, claim: publicClaim(claim) };
    }
    const taskMatch = p.match(/^\/api\/tasks\/([^/]+)(\/cancel)?$/);
    if (taskMatch && batches.has(taskMatch[1])) {
      const b = batches.get(taskMatch[1]);
      if (b.sessionId && b.sessionId !== sessionId)
        fail("task_owned", "Task belongs to another session", 409);
      if (method === "POST" && taskMatch[2]) {
        const requested = cancelBatch(b);
        return { ok: true, task: { ...publicBatch(b), cancellationRequested: requested } };
      }
      return { ok: true, task: publicBatch(b) };
    }
    if (taskMatch) {
      let task;
      try {
        task = queue.get(taskMatch[1]);
      } catch (error) {
        if (
          error.code === "task_not_found" &&
          method === "POST" &&
          taskMatch[2]
        )
          return {
            ok: true,
            task: queue.cancel(taskMatch[1], "task_cancelled", sessionId),
          };
        throw error;
      }
      if (task.sessionId && task.sessionId !== sessionId)
        fail("task_owned", "Task belongs to another session", 409);
      return {
        ok: true,
        task:
          method === "POST" && taskMatch[2] ? queue.cancel(taskMatch[1]) : task,
      };
    }
    if (p === "/api/tabs/create" && method === "POST") {
      if (sessionId) sessions.touch(sessionId);
      const created = await createTab(body.url || "about:blank");
      if (sessionId)
        sessions.claim(await resolveTab(created.tabId), sessionId, {
          created: true,
        });
      return { ok: true, ...created };
    }
    if (p === "/api/tabs/focus" && method === "POST")
      return request("POST", "/api/actions", {
        ...body,
        actions: [{ type: "focus" }],
      }, transport);
    if (p === "/api/evaluate" && method === "POST") {
      if (typeof body.expression !== "string")
        fail("invalid_request", "expression is required");
      const tabId = await resolveTab(body.tabId);
      own(tabId);
      const job = startJob(
        tabId,
        async (_, signal) => {
          signals.set(tabId, signal);
          try {
            return { ok: true, value: await evaluate(tabId, body.expression) };
          } finally {
            // Page script may have changed anything; cached observations are stale.
            state(tabId).generation++;
            state(tabId).observeCache.clear();
            signals.delete(tabId);
          }
        },
        20000,
        body.taskId,
        sessionId,
      );
      const result = await job.done;
      if (result.error)
        throw new TaskError(
          result.error.code,
          result.error.message,
          result.error.status,
        );
      return result.observation;
    }
    if (p === "/api/tabs/close" && method === "POST") {
      const tabId = await resolveTab(body.tabId);
      own(tabId);
      if (queue.active().some((job) => job.tabId === tabId))
        fail("tab_busy", "Cancel and await tasks before closing the tab", 409);
      invalidate(tabId);
      await closeTab(tabId);
      sessions.forget(tabId);
      return { ok: true };
    }
    if (p === "/api/observe" || p === "/api/read") {
      const tabId = await resolveTab(options.tabId);
      own(tabId);
      const job = startJob(
        tabId,
        async (_, signal) => {
          signals.set(tabId, signal);
          try {
            return await observe(tabId, {
              ...options,
              mode: p === "/api/read" ? "read" : options.mode,
              diff: options.diff === true || options.diff === "true",
              includeNodes:
                options.includeNodes === true ||
                options.includeNodes === "true",
              maxLength:
                options.maxLength === undefined
                  ? undefined
                  : Number(options.maxLength),
              slowPng: transport === "remote",
            });
          } finally {
            signals.delete(tabId);
          }
        },
        20000,
        options.taskId,
        sessionId,
      );
      const result = await job.done;
      if (result.error)
        throw new TaskError(
          result.error.code,
          result.error.message,
          result.error.status,
        );
      return result.observation;
    }
    if (p === "/api/batch" && method === "POST") {
      // Batches are an experimental daemon feature, gated by the local daemon
      // (BROWSER_RELAY_EXPERIMENTAL=batch); never reachable from other transports.
      if (transport !== "local")
        fail("feature_disabled", "/api/batch is only available through the local daemon", 404);
      const requests = body.requests;
      if (!Array.isArray(requests) || !requests.length || requests.length > 64)
        fail("invalid_request", "requests must contain 1–64 sub-requests");
      const batchId = body.taskId || `job_${crypto.randomUUID()}`;
      if (!/^job_[\w-]{36}$/.test(batchId)) fail("invalid_task_id", "Invalid task id");
      if (batches.has(batchId))
        fail("duplicate_task", "Task id already exists; inspect its result instead of replaying actions", 409);
      let preCancelled;
      try { preCancelled = queue.get(batchId); } catch {}
      if (preCancelled?.status === "cancelled")
        fail("task_cancelled", "This request was cancelled before execution", 409);
      const batch = {
        id: batchId,
        sessionId,
        status: "running",
        createdAt: Date.now(),
        children: requests.map((sub, index) => ({ id: sub?.id ?? index, taskId: null, status: "pending" })),
      };
      batches.set(batchId, batch);
      while (batches.size > 200) {
        const [oldId, old] = batches.entries().next().value;
        if (!old.finishedAt) break;
        batches.delete(oldId);
      }
      const runOne = async (sub, index) => {
        try { return await runChild(sub, index); }
        catch (error) {
          // A malformed child (e.g. an unparsable path) fails alone.
          batch.children[index].status = "failed";
          return { id: batch.children[index].id, ok: false, status: 400, code: "invalid_request", message: error.message || String(error) };
        }
      };
      const runChild = async (sub, index) => {
        const child = batch.children[index];
        if (batch.cancelled) {
          child.status = "skipped";
          return { id: child.id, ok: false, status: 409, code: batch.cancelled, message: "Batch cancelled before this request ran", skipped: true };
        }
        if (!sub || typeof sub !== "object" || typeof sub.path !== "string")
          throw new Error("Each batch entry requires a path");
        const subPath = new URL(sub.path, "http://relay.local").pathname;
        if (subPath === "/api/batch" || !isAutomationPath(subPath))
          throw new Error(`Unsupported batch path: ${subPath}`);
        const subMethod = String(sub.method || "POST").toUpperCase();
        let subBody = sub.body && typeof sub.body === "object" ? sub.body : {};
        let subUrl = sub.path;
        if (isTaskRequest(subMethod, subPath)) {
          // Every child gets a server-generated task id up front so a batch
          // cancel can reach it whether it is queued, running or not yet
          // submitted, and can never reach a job the batch did not create.
          const q = new URL(sub.path, "http://relay.local");
          const given = subMethod === "GET" ? q.searchParams.get("taskId") : subBody.taskId;
          if (given !== undefined && given !== null) {
            child.status = "failed";
            return { id: child.id, ok: false, status: 400, code: "invalid_request", message: "Batch children may not set taskId; the batch assigns one" };
          }
          child.taskId = `job_${crypto.randomUUID()}`;
          child.sessionId = (subMethod === "GET" ? q.searchParams.get("sessionId") : subBody.sessionId) || undefined;
          if (subMethod === "GET") {
            q.searchParams.set("taskId", child.taskId);
            subUrl = q.pathname + q.search;
          } else subBody = { ...subBody, taskId: child.taskId };
        }
        child.status = "running";
        try {
          const result = await request(subMethod, subUrl, subBody, transport);
          child.status = result?.ok === false ? (result?.task?.status === "cancelled" ? "cancelled" : "failed") : "succeeded";
          return {
            id: child.id,
            ok: result?.ok !== false,
            status: result?.ok === false ? result.status || 400 : 200,
            ...(child.taskId ? { taskId: child.taskId } : {}),
            result,
          };
        } catch (error) {
          child.status = error.code === "task_cancelled" || batch.cancelled ? "cancelled" : "failed";
          return {
            id: child.id,
            ok: false,
            status: error.status || 500,
            code: error.code || "automation_failed",
            message: error.message || String(error),
            ...(child.taskId ? { taskId: child.taskId } : {}),
          };
        }
      };
      const parallel = body.parallel !== false;
      let results;
      try {
        results = parallel
          ? await Promise.all(requests.map((sub, i) => runOne(sub, i)))
          : await (async () => {
              const out = [];
              for (let i = 0; i < requests.length; i++) out.push(await runOne(requests[i], i));
              return out;
            })();
      } finally {
        // Always finalise, so a running entry never pins the pruning queue.
        batch.finishedAt = Date.now();
        if (!results) batch.status = "failed";
      }
      batch.status = batch.cancelled ? "cancelled" : results.every((r) => r.ok) ? "completed" : "failed";
      if (batch.cancelled)
        batch.error = { code: batch.cancelled, message: "Batch cancelled; completed requests were not undone", status: 409 };
      return {
        ok: !batch.cancelled && results.every((r) => r.ok),
        ...(batch.cancelled ? { code: batch.cancelled, status: 409, message: batch.error.message } : {}),
        taskId: batchId,
        count: results.length,
        succeeded: results.filter((r) => r.ok).length,
        results,
        task: publicBatch(batch),
      };
    }
    if (p === "/api/actions" && method === "POST") {
      validate(body.actions);
      if (body.expectUrl !== undefined && urlPatternError(body.expectUrl))
        fail("invalid_request", `expectUrl: ${urlPatternError(body.expectUrl)}`);
      if (
        !["none", "snapshot", "read", "screenshot", "both", "compact"].includes(
          body.observe || "snapshot",
        )
      )
        fail(
          "invalid_request",
          "observe must be none, snapshot, read, screenshot, both, or compact",
        );
      if (!body.tabId)
        fail("invalid_request", "Explicit tabId is required for actions");
      const tabId = await resolveTab(body.tabId),
        timeoutMs = integer(body.timeoutMs, 20000, 1, 120000);
      own(tabId);
      if (timeoutMs > 20000 && body.async !== true)
        fail(
          "async_required",
          "Tasks longer than 20 seconds must use async:true",
        );
      const isCompoundEligible = (a) => {
        if (!["fill", "select", "check", "click", "wait", "assert"].includes(a.type)) return false;
        if (a.type === "assert") return typeof a.expression === "string" || !!mainFrameCssSelector(a.target);
        if (!mainFrameCssSelector(a.target)) return false;
        if (a.type !== "wait" && a.timeoutMs) return false;
        if (a.button && a.button !== "left") return false;
        return true;
      };
      const tryCompoundBatch = async (tabId, slice, forceDom, job, signal) => {
        // The page program runs on its own once started. Each action boundary
        // checks a per-run stop flag so cancellation or timeout can stop it.
        const stopKey = `__browserRelayCompound_${crypto.randomUUID().replace(/-/g, "")}`;
        const specs = slice.map((a) => ({
          type: a.type,
          selector: a.target ? mainFrameCssSelector(a.target) : null,
          text: a.text,
          submit: !!a.submit,
          value: a.value,
          checked: a.checked,
          state: a.state || "visible",
          timeoutMs: a.timeoutMs ?? 5000,
          expression: a.expression,
          textEquals: a.textEquals,
          textIncludes: a.textIncludes,
          attr: a.attr,
          attrValue: a.attrValue,
          count: a.count,
          message: a.message,
        }));
        const expr = `(async () => {
          const forceDom = ${!!forceDom};
          const stopKey = ${JSON.stringify(stopKey)};
          // The flag lives in this closure; the page only sees a frozen,
          // non-configurable stop function it cannot replace or remove.
          const control = { stopped: false };
          Object.defineProperty(globalThis, stopKey, { value: Object.freeze(() => { control.stopped = true; return true; }), configurable: false, writable: false, enumerable: false });
          const cancelledError = { code: 'task_cancelled', message: 'Task cancelled; later actions were not run', status: 409 };
          const live = () => { if (control.stopped) throw cancelledError; };
          const specs = ${JSON.stringify(specs)};
          const results = [];
          const findAll = (sel) => {
            const found = [];
            const walk = (root) => {
              found.push(...root.querySelectorAll(sel));
              for (const el of root.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot);
            };
            walk(document);
            return found;
          };
          const findOne = (sel) => {
            let found;
            try { found = findAll(sel); } catch (err) { throw { code: 'invalid_target', message: err.message || String(err) }; }
            if (found.length !== 1) throw { code: 'invalid_target', message: 'Expected one element; found ' + found.length };
            return found[0];
          };
          const hitTest = (element, x, y) => {
            let target = element;
            for (;;) {
              const root = target.getRootNode();
              const hit = root.elementFromPoint?.(x, y);
              if (!hit || (hit !== target && !target.contains(hit))) return false;
              if (!root.host) return true;
              target = root.host;
            }
          };
          const prepareEl = (el) => {
            el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            const r = el.getBoundingClientRect(), s = getComputedStyle(el);
            const visible = r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
            if (!visible) throw { code: 'element_not_visible', message: 'Target is not visible' };
            if (el.matches(':disabled') || el.closest('[aria-disabled="true"]'))
              throw { code: 'element_disabled', message: 'Target is disabled' };
            if (!hitTest(el, r.x + r.width / 2, r.y + r.height / 2))
              throw { code: 'element_obscured', message: 'Target is covered by another element' };
            return el;
          };
          const setNativeValue = (el, val) => {
            const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const desc = Object.getOwnPropertyDescriptor(proto, 'value');
            if (desc && desc.set) desc.set.call(el, val);
            else el.value = val;
          };
          const getCheckState = (el) => {
            if (['checkbox', 'radio'].includes(el.type)) return { checked: el.checked, radio: el.type === 'radio' };
            const role = el.getAttribute('role'), ch = el.getAttribute('aria-checked');
            if (!['checkbox', 'radio', 'switch'].includes(role) || !['true', 'false', 'mixed'].includes(ch))
              throw { code: 'not_checkable', message: 'not_checkable' };
            return { checked: ch === 'mixed' ? null : ch === 'true', radio: role === 'radio' };
          };
          const waitForSel = (sel, stateName, tMs) => new Promise((resolve, reject) => {
            const deadline = Date.now() + tMs;
            const check = () => {
              let found;
              try { found = findAll(sel); } catch (err) { return { err: { code: 'invalid_target', message: err.message || String(err) } }; }
              if (found.length === 0) return (stateName === 'hidden' || stateName === 'detached') ? { ok: true } : null;
              if (found.length > 1) return { err: { code: 'invalid_target', message: 'Expected one element; found ' + found.length } };
              const el = found[0];
              if (stateName === 'attached') return { ok: true };
              if (stateName === 'detached') return null;
              const r = el.getBoundingClientRect(), s = getComputedStyle(el);
              const visible = r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden';
              const enabled = !el.matches(':disabled') && !el.closest('[aria-disabled="true"]');
              if (stateName === 'visible' && visible) return { ok: true };
              if (stateName === 'enabled' && visible && enabled) return { ok: true };
              if (stateName === 'hidden' && !visible) return { ok: true };
              return null;
            };
            const imm = check();
            if (imm) return imm.err ? reject(imm.err) : resolve();
            let done = false, obs, iv, tm;
            const finish = (res) => {
              if (done) return;
              done = true;
              if (obs) obs.disconnect();
              if (iv) clearInterval(iv);
              if (tm) clearTimeout(tm);
              if (res.err) reject(res.err); else resolve();
            };
            const probe = () => {
              if (control.stopped) return finish({ err: cancelledError });
              const r = check();
              if (r) finish(r);
              else if (Date.now() >= deadline) finish({ err: { code: 'wait_timeout', message: 'Target did not reach the requested state', status: 408 } });
            };
            if (document.documentElement) {
              obs = new MutationObserver(probe);
              obs.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
            }
            iv = setInterval(probe, 30);
            tm = setTimeout(() => finish({ err: { code: 'wait_timeout', message: 'Target did not reach the requested state', status: 408 } }), Math.max(1, deadline - Date.now()));
          });

          try {
            for (const a of specs) {
              live();
              const t0 = performance.now();
              if (a.type === 'fill') {
                const el = prepareEl(findOne(a.selector));
                const editable = el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && ['text','search','email','tel','url','password','number'].includes(el.type));
                if (!editable || el.readOnly) throw { code: 'not_editable', message: 'not_editable' };
                el.focus();
                if (el.isContentEditable) el.textContent = a.text;
                else setNativeValue(el, a.text);
                el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: a.text }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
                if (a.submit) {
                  const ke = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
                  el.dispatchEvent(new KeyboardEvent('keydown', ke));
                  el.dispatchEvent(new KeyboardEvent('keypress', ke));
                  el.dispatchEvent(new KeyboardEvent('keyup', ke));
                }
                results.push({ type: 'fill', elapsedMs: Math.round(performance.now() - t0), typed: true, strategy: 'dom-fused' });
              } else if (a.type === 'select') {
                const el = prepareEl(findOne(a.selector));
                if (el.tagName !== 'SELECT') throw { code: 'not_select', message: 'not_select' };
                const tidy = (t) => String(t).replace(/\\s+/g, ' ').trim();
                const vals = (Array.isArray(a.value) ? a.value : [a.value]).map((v) => {
                  let hits = Array.from(el.options).filter(o => o.value === v);
                  if (!hits.length) hits = Array.from(el.options).filter(o => tidy(o.label) === tidy(v));
                  if (!hits.length) throw { code: 'option_not_found', message: 'option_not_found' };
                  if (new Set(hits.map(o => o.value)).size > 1) throw { code: 'option_ambiguous', message: 'option_ambiguous' };
                  return hits[0].value;
                });
                if (!el.multiple && vals.length > 1) throw { code: 'not_multiple_select', message: 'not_multiple_select' };
                if (Array.from(el.options).some(o => vals.includes(o.value) && (o.disabled || (o.parentElement?.tagName === 'OPTGROUP' && o.parentElement.disabled)))) throw { code: 'option_disabled', message: 'option_disabled' };
                for (const opt of el.options) opt.selected = vals.includes(opt.value);
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
                results.push({ type: 'select', elapsedMs: Math.round(performance.now() - t0), selected: Array.from(el.selectedOptions).map(o => o.value), strategy: 'dom-fused' });
              } else if (a.type === 'check') {
                const el = prepareEl(findOne(a.selector));
                const cur = getCheckState(el);
                if (cur.checked === a.checked) {
                  results.push({ type: 'check', elapsedMs: Math.round(performance.now() - t0), checked: a.checked, changed: false });
                } else {
                  if (cur.radio && !a.checked) throw { code: 'not_checkable', message: 'Radio controls cannot be unchecked directly' };
                  el.click();
                  const after = getCheckState(el);
                  if (after.checked !== a.checked) throw { code: 'checked_state_mismatch', message: 'Control did not reach requested checked state' };
                  results.push({ type: 'check', elapsedMs: Math.round(performance.now() - t0), checked: after.checked, changed: true, strategy: 'dom-fused' });
                }
              } else if (a.type === 'click') {
                const el = prepareEl(findOne(a.selector));
                if (typeof el.click !== 'function') throw { code: 'element_action_failed', message: 'Element is not clickable' };
                el.click();
                results.push({ type: 'click', elapsedMs: Math.round(performance.now() - t0), clicked: true, strategy: 'dom-fused' });
              } else if (a.type === 'wait') {
                await waitForSel(a.selector, a.state, a.timeoutMs);
                live();
                results.push({ type: 'wait', elapsedMs: Math.round(performance.now() - t0), matched: true, strategy: 'dom-fused' });
              } else if (a.type === 'assert') {
                if (typeof a.expression === 'string') {
                  let ok = (0, eval)(a.expression);
                  if (ok && typeof ok.then === 'function') ok = await ok;
                  live();
                  if (ok !== true) throw { code: 'assertion_failed', message: a.message || ('Assertion expression must return true; got a value of type ' + (ok === null ? 'null' : typeof ok)) };
                  results.push({ type: 'assert', elapsedMs: Math.round(performance.now() - t0), asserted: true, value: true });
                } else {
                  const found = findAll(a.selector);
                  if (a.count !== undefined && found.length !== Number(a.count))
                    throw { code: 'assertion_failed', message: 'Expected count ' + a.count + ', got ' + found.length };
                  if (!found.length) throw { code: 'assertion_failed', message: 'No element matched ' + a.selector };
                  const text = (found[0].innerText ?? found[0].textContent ?? '').trim();
                  if (a.textEquals !== undefined && text !== a.textEquals)
                    throw { code: 'assertion_failed', message: 'Expected text ' + a.textEquals + ', got ' + text };
                  if (a.textIncludes !== undefined && !text.includes(a.textIncludes))
                    throw { code: 'assertion_failed', message: 'Expected text to include ' + a.textIncludes + ', got ' + text };
                  if (a.attr !== undefined) {
                    const av = found[0].getAttribute(a.attr);
                    if (av === null) throw { code: 'assertion_failed', message: 'Missing attribute ' + a.attr };
                    if (a.attrValue !== undefined && av !== a.attrValue)
                      throw { code: 'assertion_failed', message: 'Expected attr ' + a.attrValue + ', got ' + av };
                  }
                  results.push({ type: 'assert', elapsedMs: Math.round(performance.now() - t0), asserted: true, count: found.length });
                }
              }
            }
            return { ok: true, results };
          } catch (err) {
            return { ok: false, results, error: { code: err?.code || 'action_failed', message: err?.message || String(err), status: err?.status || 409 } };
          } finally {
            control.stopped = true;
          }
        })()`;
        checkCancelled(signal);
        const program = send(tabId, "Runtime.evaluate", {
          expression: expr,
          returnByValue: true,
          awaitPromise: true,
        });
        let onAbort;
        const aborted = new Promise((_, reject) => {
          onAbort = () => reject(new TaskError("task_cancelled", "Task cancelled; completed actions were not undone", 409));
          signal.addEventListener("abort", onAbort, { once: true });
        });
        let r;
        try {
          r = await Promise.race([program, aborted]);
        } catch (error) {
          if (signal.aborted) {
            // Raise the stop flag, then keep the tab queued until the page has
            // seen it (JS is single-threaded, so the program cannot start
            // another action afterwards) and the program has wound down.
            const stop = send(tabId, "Runtime.evaluate", {
              expression: `(() => { const f = globalThis[${JSON.stringify(stopKey)}]; return typeof f === "function" && f() === true; })()`,
              returnByValue: true,
            }).then((res) => res?.result?.value === true, () => false);
            // Confirmed stop: the page cannot start another action, so wait
            // at most 2 s for it to wind down. Unconfirmed: hold the tab until
            // the program itself settles (or its context is destroyed).
            job.hold(stop.then((confirmed) => confirmed
              ? Promise.race([program.catch(() => {}), new Promise((resolve) => setTimeout(resolve, 2000))])
              : program.catch(() => {})));
          }
          // The page program may have run any number of actions before the
          // abort or timeout; the count of completed actions is unknown.
          job.progressUncertain = true;
          throw error;
        } finally {
          signal.removeEventListener("abort", onAbort);
        }
        if (r.exceptionDetails) {
          job.progressUncertain = true;
          fail("element_action_failed", r.exceptionDetails.text || "Compound batch failed", 422);
        }
        return r.result?.value;
      };
      const { id, done } = startJob(
        tabId,
        async (job, signal) => {
          sessions.check(tabId, sessionId);
          signals.set(tabId, signal);
          try {
            if (body.expectUrl !== undefined) {
              // Page precondition, checked inside the job so nothing else can
              // act on the tab between this check and the first action.
              const href = await evaluate(tabId, "location.href");
              if (!matchesUrlPattern(body.expectUrl, href))
                fail("precondition_failed", `Tab is on ${href}, not ${body.expectUrl}; no actions were run`, 412);
            }
            const forceDom = body.fastPath === true || body.strategy === "fast" || body.strategy === "dom";
            if (forceDom) pipelined.add(tabId);
            // Synthetic (fused DOM) execution is opt-in only.
            const canCompoundAll =
              forceDom &&
              body.actions.length >= 2 &&
              body.actions.every(isCompoundEligible);
            let compoundHandled = false;
            if (canCompoundAll) {
              const compound = await tryCompoundBatch(tabId, body.actions, forceDom, job, signal);
              if (compound && !compound.__fallback) {
                for (const item of compound.results || []) job.results.push(item);
                if (!compound.ok) {
                  fail(
                    compound.error?.code || "action_failed",
                    compound.error?.message || "Compound batch failed",
                    compound.error?.status || 409,
                  );
                }
                compoundHandled = true;
              }
            }
            if (!compoundHandled) {
              for (const [index, action] of body.actions.entries()) {
                checkCancelled(signal);
                job.currentAction = { index, type: action.type };
                const start = Date.now(),
                  result = await perform(tabId, action, signal);
                job.results.push({
                  type: action.type,
                  elapsedMs: Date.now() - start,
                  ...result,
                });
                job.currentAction = undefined;
                // A repeat that stopped short of what it was for must not be
                // followed by actions that assume it got there.
                if (action.type === "repeat" && index < body.actions.length - 1 && result.stoppedBecause !== "until" &&
                  (action.until || !["disabled", "gone", "limit"].includes(result.stoppedBecause)))
                  fail("repeat_stopped", `repeat stopped (${result.stoppedBecause}) after ${result.repeated} steps; later actions were not run`, 409);
              }
            }
            state(tabId).generation++;
            state(tabId).observeCache.clear();
            checkCancelled(signal);
            if (body.observe !== "none") await settle(tabId, signal);
            return body.observe === "none"
              ? undefined
              : await observe(tabId, {
                  mode: body.observe,
                  compact: body.compact === true,
                  sessionId: body.sessionId,
                  diff: body.diff !== false,
                  controls: true,
                  maxLength: body.maxLength,
                  slowPng: transport === "remote",
                });
          } catch (error) {
            // A failed group still says where the page is, so the next move
            // does not need a separate look.
            if (body.observe !== "none" && !signal.aborted) {
              try {
                state(tabId).observeCache.clear();
                await settle(tabId, signal, 1500);
                job.observation = await observe(tabId, {
                  sessionId: body.sessionId, diff: body.diff !== false, controls: true,
                  maxLength: body.maxLength, slowPng: transport === "remote",
                });
              } catch {
                // The original failure matters more than a missing look.
              }
            }
            throw error;
          } finally {
            // Successful, failed or cancelled: the page may have changed.
            state(tabId).generation++;
            state(tabId).observeCache.clear();
            await releaseInputs(tabId);
            pipelined.delete(tabId);
            signals.delete(tabId);
          }
        },
        timeoutMs,
        body.taskId,
        sessionId,
      );
      if (body.async === true) return { ok: true, task: queue.get(id) };
      const task = await done;
      return {
        ok: task.status === "completed",
        task,
        ...(task.error
          ? {
              code: task.error.code,
              message: task.error.message,
              error: task.error.message,
              status: task.error.status,
            }
          : {}),
      };
    }
    fail(
      "endpoint_not_found",
      `Unknown automation endpoint: ${method} ${p}`,
      404,
    );
  }
  return {
    request,
    observe,
    screenshot,
    invalidate,
    activeTasks: queue.active,
    sessions,
    disconnect: (transport = "local") => {
      for (const job of queue.active())
        if (jobOrigins.get(job.id) === transport)
          queue.cancel(job.id, "extension_disconnected");
      for (const [id, origin] of sessionOrigins)
        if (origin === transport) {
          sessions.stop(id, "extension_disconnected");
          sessionOrigins.delete(id);
        }
    },
    cancelAll: queue.cancelAll,
    attachChild: (tabId, entry) => {
      if (!children.has(tabId)) children.set(tabId, new Map());
      children.get(tabId).set(entry.targetInfo.targetId, entry);
    },
    detachChild: (tabId, sessionId) => {
      for (const [id, c] of children.get(tabId) || [])
        if (c.sessionId === sessionId) children.get(tabId).delete(id);
    },
    close: (tabId) => {
      withdrawn.add(tabId);
      invalidate(tabId);
      sessions.forget(tabId);
      children.delete(tabId);
      queue.cancelTab(tabId);
    },
  };
}
