import { useEffect, useMemo, useRef, useState } from "react";
import { ReactDiagram } from "gojs-react";
import * as go from "gojs";
import { createDiagram } from "./gojsTemplates";
import { useDiagram } from "../context/DiagramContext";
import { getDiagram, updateDiagram } from "../api/diagrams";
import { useParams, useSearchParams } from "react-router-dom";
import { getSocket } from "../api/socket";
import { nanoid } from "nanoid";
import AIChatModal from "./AIChatModal";
import { actOnDiagram, analyzeImageToModel } from "../api/ai"; // analyzeImageToModel

export default function DiagramCanvas() {
  const { registerDiagram, setModelJson, modelJson } = useDiagram();
  const [diagram, setDiagram] = useState(null);
  const [loading, setLoading] = useState(true);

  const initialLoadedRef = useRef(false);
  const debounceRef = useRef(null);
  const lastAppliedJsonRef = useRef("");
  const isApplyingFromJsonRef = useRef(false);
  const isLoadingRef = useRef(false);
  const socketRef = useRef(null);
  const clientIdRef = useRef(nanoid());

  const [chatOpen, setChatOpen] = useState(false);
  const aiRunIdPendingRef = useRef(null);

  const { id: idFromRoute } = useParams();
  const [qs] = useSearchParams();
  const idFromQuery = qs.get("diagramId") || qs.get("did") || "";
  const diagramId = idFromRoute || idFromQuery || "";

  const PAGE_STYLE = { width: "8.5in", height: "13in" };
  const PAGE_PX = { w: 8.5 * 96, h: 13 * 96 };

  const canvasCardRef = useRef(null);
  const [fabPos, setFabPos] = useState({ top: -9999, left: -9999, visible: false });

  // ===== Posición botón IA =====
  useEffect(() => {
    const BTN = 56, M = 12;
    const update = () => {
      const el = canvasCardRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const top = Math.max(r.top + M, M);
      const left = Math.min(r.right - BTN - M, window.innerWidth - BTN - M);
      const visible = r.bottom > 0 && r.top < window.innerHeight;
      setFabPos({ top, left, visible });
    };
    update();
    const onScroll = () => requestAnimationFrame(update);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    const ro = new ResizeObserver(update);
    if (canvasCardRef.current) ro.observe(canvasCardRef.current);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      ro.disconnect();
    };
  }, []);

  // ===== Fallbacks globales para impresión =====
  const ensureGlobalRegs = (d) => {
    try {
      window.__activeDiagram = d;
      if (!Array.isArray(window.__goDiagrams)) window.__goDiagrams = [];
      if (!window.__goDiagrams.includes(d)) window.__goDiagrams.push(d);
    } catch {}
  };
  const removeGlobalRegs = (d) => {
    try {
      if (window.__activeDiagram === d) delete window.__activeDiagram;
      if (Array.isArray(window.__goDiagrams)) {
        window.__goDiagrams = window.__goDiagrams.filter(x => x !== d);
      }
    } catch {}
  };

  // ===== Crear e inicializar GoJS Diagram =====
  const initDiagram = useMemo(() => {
    return () => {
      const d = createDiagram?.();
      if (!d) return null;

      d.isEnabled = true;
      d.isReadOnly = false;
      d.allowMove = true;
      d.toolManager.draggingTool.isEnabled = true;
      d.undoManager.isEnabled = true;

      if (d.div) d.div.style.background = "#f5f6f8";
      d.toolManager.mouseWheelBehavior = go.ToolManager.WheelZoom;
      if (d.grid) {
        d.grid.visible = true;
        d.grid.gridCellSize = new go.Size(20, 20);
      }
      d.initialDocumentSpot = go.Spot.TopLeft;
      d.initialViewportSpot = go.Spot.TopLeft;
      d.padding = 0;
      d.fixedBounds = new go.Rect(0, 0, PAGE_PX.w, PAGE_PX.h);
      d.hasHorizontalScrollbar = false;
      d.hasVerticalScrollbar = false;
      d.toolManager.panningTool.isEnabled = false;

      d.commandHandler.doKeyDown = function () {
        const e = d.lastInput;
        if (["Left", "Right", "Up", "Down"].includes(e.key)) return;
        go.CommandHandler.prototype.doKeyDown.call(this);
      };

      // 🔔 Apagar overlay cuando GoJS termina el primer layout
      d.addDiagramListener("InitialLayoutCompleted", () => {
        try { setLoading(false); } catch {}
        ensureGlobalRegs(d);
      });

      // Guardado + realtime incremental
      const onModelChanged = (e) => {
        if (!e.isTransactionFinished) return;
        if (d.undoManager.isUndoingRedoing) return;
        if (!initialLoadedRef.current) return;
        if (isLoadingRef.current) return;
        if (isApplyingFromJsonRef.current) return;

        const jsonStr = d.model.toJson();
        let snapshot;
        try { snapshot = JSON.parse(jsonStr); } catch { snapshot = {}; }

        const hasVisuals = d.nodes.count > 0 || d.links.count > 0;
        const isEmpty = !snapshot.nodeDataArray?.length && !snapshot.linkDataArray?.length;
        if (isEmpty && hasVisuals) return;

        try {
          const last = JSON.parse(lastAppliedJsonRef.current || "{}");
          const lastHadData =
            (last?.nodeDataArray?.length || 0) > 0 ||
            (last?.linkDataArray?.length || 0) > 0;
          if (isEmpty && lastHadData) return;
        } catch {}

        setModelJson(JSON.stringify(snapshot, null, 2));

        if (debounceRef.current) clearTimeout(debounceRef.current);
        debounceRef.current = setTimeout(async () => {
          try {
            if (!diagramId) return;
            await updateDiagram(diagramId, {
              modelJson: jsonStr,
              aiRunId: aiRunIdPendingRef.current || null,
            });
            aiRunIdPendingRef.current = null;
          } catch (err) {
            console.error("Error guardando diagrama:", err);
          }
        }, 300);

        // Realtime incremental
        try {
          const sock = socketRef.current;
          if (sock && diagramId) {
            const incrementalJson = d.model.toIncrementalJson(e);
            sock.emit("diagram:change", {
              diagramId,
              incrementalJson,
              clientVersion: Date.now(),
              source: clientIdRef.current,
            });
          }
        } catch (err) {
          console.warn("No pude emitir cambio realtime:", err);
        }
      };

      d.addModelChangedListener(onModelChanged);
      d.__dispose = () => d.removeModelChangedListener(onModelChanged);

      // Registrar en contexto + fallbacks
      try { registerDiagram?.(d); } catch {}
      ensureGlobalRegs(d);

      setDiagram(d);
      return d;
    };
  }, [diagramId, registerDiagram]);

  // ===== Carga inicial del modelo =====
  useEffect(() => {
    if (!diagram) return;

    (async () => {
      setLoading(true);
      isLoadingRef.current = true;
      isApplyingFromJsonRef.current = true;
      try {
        if (!diagramId) {
          const empty = {
            class: "go.GraphLinksModel",
            nodeDataArray: [],
            linkDataArray: [],
          };
          diagram.animationManager.isEnabled = false;
          diagram.model = go.Model.fromJson(empty);
          setLoading(false);
          setModelJson(JSON.stringify(empty, null, 2));
          lastAppliedJsonRef.current = JSON.stringify(empty);
        } else {
          const dto = await getDiagram(diagramId);
          const raw = dto?.modelJson;
          let model;
          try { model = typeof raw === "string" ? JSON.parse(raw) : raw ?? {}; }
          catch { model = {}; }

          if (!model.class || model.class === "GraphLinksModel")
            model.class = "go.GraphLinksModel";
          if (!Array.isArray(model.nodeDataArray)) model.nodeDataArray = [];
          if (!Array.isArray(model.linkDataArray)) model.linkDataArray = [];
          if (!model.nodeKeyProperty) model.nodeKeyProperty = "key";
          if (!model.linkKeyProperty) model.linkKeyProperty = "key";
          if (!model.linkCategoryProperty) model.linkCategoryProperty = "category";

          for (const n of model.nodeDataArray) {
            if (!n.loc && (n.position || n.location)) {
              const p = n.position || n.location;
              if (typeof p === "string") n.loc = p;
              else if (p && typeof p.x === "number" && typeof p.y === "number")
                n.loc = `${p.x} ${p.y}`;
            }
          }

          diagram.animationManager.isEnabled = false;
          diagram.model = go.Model.fromJson(model);
          setLoading(false);
          lastAppliedJsonRef.current = JSON.stringify(model);
        }
      } catch (e) {
        console.error("No se pudo cargar el diagrama:", e);
        const empty = {
          class: "go.GraphLinksModel",
          nodeDataArray: [],
          linkDataArray: [],
        };
        diagram.animationManager.isEnabled = false;
        diagram.model = go.Model.fromJson(empty);
        setLoading(false);
        setModelJson(JSON.stringify(empty, null, 2));
      } finally {
        initialLoadedRef.current = true;
        isLoadingRef.current = false;
        isApplyingFromJsonRef.current = false;
      }
    })();

    return () => {
      if (diagram?.__dispose) diagram.__dispose();
      try { registerDiagram?.(null); } catch {}
      removeGlobalRegs(diagram);
    };
  }, [diagram, diagramId]);

  // ===== Aplicar cambios de modelJson externo =====
  useEffect(() => {
    if (!diagram) return;

    const txt = (modelJson ?? "").trim();
    if (!txt) return;
    if (txt === lastAppliedJsonRef.current) return;

    try {
      let obj = typeof modelJson === "string" ? JSON.parse(modelJson) : modelJson;
      if (!obj || typeof obj !== "object") return;

      if (!obj.class || obj.class === "GraphLinksModel")
        obj.class = "go.GraphLinksModel";
      obj.nodeKeyProperty = obj.nodeKeyProperty || "key";
      obj.linkKeyProperty = obj.linkKeyProperty || "key";
      obj.linkCategoryProperty = obj.linkCategoryProperty || "category";
      if (!Array.isArray(obj.nodeDataArray)) obj.nodeDataArray = [];
      if (!Array.isArray(obj.linkDataArray)) obj.linkDataArray = [];

      const prev = initialLoadedRef.current;
      initialLoadedRef.current = false;
      isApplyingFromJsonRef.current = true;

      const wasAnim = diagram.animationManager.isEnabled;
      diagram.animationManager.isEnabled = false;
      diagram.model = go.Model.fromJson(obj);
      if (diagram.nodes.count > 0) diagram.zoomToFit();
      diagram.animationManager.isEnabled = wasAnim;

      lastAppliedJsonRef.current =
        typeof modelJson === "string" ? modelJson : JSON.stringify(obj);
      initialLoadedRef.current = prev;

      setLoading(false);
    } catch (e) {
      console.error("JSON inválido al aplicar en el diagrama:", e);
    } finally {
      isApplyingFromJsonRef.current = false;
    }
  }, [diagram, modelJson, diagramId]);

  // ===== Atajos básicos =====
  useEffect(() => {
    if (!diagram) return;
    const onKey = (e) => {
      const tag = (e.target && e.target.tagName) || "";
      if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
      if (e.key === "+" || e.key === "=") { e.preventDefault(); diagram.commandHandler.increaseZoom(); }
      else if (e.key === "-" || e.key === "_") { e.preventDefault(); diagram.commandHandler.decreaseZoom(); }
      else if (e.key.toLowerCase() === "f") { e.preventDefault(); diagram.zoomToFit(); }
      else if (e.key === "0") { e.preventDefault(); diagram.scale = 1; }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [diagram]);

  // ===== Realtime con Socket.IO =====
  useEffect(() => {
    if (!diagram || !diagramId) return;

    const socket = getSocket();
    socketRef.current = socket;

    socket.emit("diagram:join", { diagramId, userId: "anon" });

    const onRemoteChange = ({ diagramId: dId, incrementalJson, modelJson, source }) => {
      if (dId !== diagramId) return;
      if (source && source === clientIdRef.current) return;

      try {
        isApplyingFromJsonRef.current = true;

        const wasAnim = diagram.animationManager.isEnabled;
        diagram.animationManager.isEnabled = false;

        if (incrementalJson) {
          diagram.commit((d) => { d.model.applyIncrementalJson(incrementalJson); }, "apply incremental");
        } else if (modelJson) {
          diagram.model = go.Model.fromJson(JSON.parse(modelJson));
        }

        if (diagram.nodes.count > 0) diagram.zoomToFit();
        diagram.animationManager.isEnabled = wasAnim;

        if (modelJson) {
          lastAppliedJsonRef.current = modelJson;
          setModelJson(JSON.stringify(JSON.parse(modelJson), null, 2));
        }

        setLoading(false);
      } catch (e) {
        console.error("No pude aplicar cambio remoto:", e);
      } finally {
        isApplyingFromJsonRef.current = false;
      }
    };

    socket.on("diagram:changed", onRemoteChange);
    return () => socket.off("diagram:changed", onRemoteChange);
  }, [diagram, diagramId, setModelJson]);

  // ===== Helpers de IA =====
  function normalizeGoJsModel(obj) {
    const m = obj && typeof obj === "object" ? obj : {};
    if (!m.class || m.class === "GraphLinksModel") m.class = "go.GraphLinksModel";
    if (!Array.isArray(m.nodeDataArray)) m.nodeDataArray = [];
    if (!Array.isArray(m.linkDataArray)) m.linkDataArray = [];
    if (!m.nodeKeyProperty) m.nodeKeyProperty = "key";
    if (!m.linkKeyProperty) m.linkKeyProperty = "key";
    if (!m.linkCategoryProperty) m.linkCategoryProperty = "category";
    return m;
  }

  function fromNodesEdges(obj = {}) {
    const nodes = Array.isArray(obj.nodes) ? obj.nodes : [];
    const edges = Array.isArray(obj.edges) ? obj.edges : [];
    return normalizeGoJsModel({
      class: "go.GraphLinksModel",
      nodeDataArray: nodes.map((n, i) => ({
        key: n.key ?? n.name ?? `N${i + 1}`,
        category: "class",
        name: n.name ?? `Clase${i + 1}`,
        attributes: n.attributes || [],
        operations: n.operations || [],
        loc: (typeof n.x === "number" && typeof n.y === "number") ? `${n.x} ${n.y}` : undefined,
        ...n.extra
      })),
      linkDataArray: edges.map((e, i) => ({
        key: e.key ?? `L${i + 1}`,
        from: e.from, to: e.to,
        category: e.category || "association",
        fromMultiplicity: e.mFrom || e.fromMultiplicity || "",
        toMultiplicity: e.mTo || e.toMultiplicity || "",
        label: e.label,
        ...e.extra
      })),
    });
  }

  // ==== Helpers de merge/normalización ====
  function normAttr(a) {
    if (a == null) return null;
    if (typeof a === "string") return { name: a.trim(), type: "string", nullable: true };
    const name = String(a.name || "").trim();
    if (!name) return null;
    return {
      name,
      type: (a.type ?? "string"),
      nullable: a.nullable ?? true,
      ...a,
    };
  }
  function normOp(o) {
    if (o == null) return null;
    if (typeof o === "string") return { name: o.trim() };
    const name = String(o.name || "").trim();
    if (!name) return null;
    return { name, ...o };
  }

  // Fusiona por "name" sin perder lo que ya existe
  function mergeByName(oldArr = [], newArr = [], normalizer = (x)=>x) {
    const byName = new Map();
    for (const a of Array.isArray(oldArr) ? oldArr : []) {
      const name = String(a?.name || "").trim();
      if (!name) continue;
      byName.set(name.toLowerCase(), { ...a });
    }
    for (const raw of Array.isArray(newArr) ? newArr : []) {
      const a = normalizer(raw);
      if (!a) continue;
      const key = a.name.toLowerCase();
      const prev = byName.get(key) || { name: a.name };
      byName.set(key, { ...prev, ...a });
    }
    return Array.from(byName.values());
  }

  function hasLink(d, from, to, category) {
    return Array.from(d.links).some(
      (l) =>
        l.data &&
        l.data.from === from &&
        l.data.to === to &&
        (l.data.category || "association") === category
    );
  }

  // === Helpers para localizar/eliminar clases y atributos ===
  function findNodeByNameOrKey(model, name) {
    if (!name) return null;
    const trimmed = String(name).trim();
    let node = model.findNodeDataForKey(trimmed);
    if (node) return node;
    try {
      node = (model.nodeDataArray || []).find(
        (n) => (n.name || "").toLowerCase() === trimmed.toLowerCase()
      );
    } catch {}
    return node || null;
  }

  function removeClassAndLinks(model, className) {
    const node = findNodeByNameOrKey(model, className);
    if (!node) return;
    const key = node.key || node.name || String(className).trim();

    // eliminar links conectados
    const toRemove = [];
    try {
      for (const ld of model.linkDataArray || []) {
        if (ld.from === key || ld.to === key) toRemove.push(ld);
      }
    } catch {}
    for (const ld of toRemove) model.removeLinkData(ld);

    // eliminar el nodo
    model.removeNodeData(node);
  }

  function removeAttributesFromClass(model, className, attrsToRemove = []) {
    const node = findNodeByNameOrKey(model, className);
    if (!node) return;

    const toRemove = new Set(
      (attrsToRemove || [])
        .map((s) => String(s || "").trim().toLowerCase())
        .filter(Boolean)
    );

    const current = Array.isArray(node.attributes) ? node.attributes : [];
    const next = current.filter((a) => {
      if (a == null) return false; // purga nulos
      const name = typeof a === "string" ? a : String(a.name || "");
      return !toRemove.has(name.trim().toLowerCase());
    });

    // Importante: setDataProperty para notificar a GoJS
    model.setDataProperty(node, "attributes", next);
  }

  function applyOps(d, payload) {
    if (!d || !payload) return;
    const ops = Array.isArray(payload.ops) ? payload.ops : [];
    const m = d.model;

    // Soporta setModel (reset total) si alguna vez lo usas
    const full = ops.find((o) => o.type === "setModel");
    if (full && full.model) {
      const next = normalizeGoJsModel(full.model);
      replaceModel(next);
      return;
    }

    m.startTransaction("ai upsert");

    for (const op of ops) {
      // ===== Clases =====
      if (op.type === "add_classes" && Array.isArray(op.classes)) {
        for (const c of op.classes) {
          if (!c || !c.name) continue;
          const key = String(c.name).trim();
          const exists = m.findNodeDataForKey(key);

          if (!exists) {
            // Nueva clase
            m.addNodeData({
              key,
              category: "class",
              name: c.name,
              stereotype: c.stereotype || undefined,
              abstract: !!c.abstract,
              attributes: (Array.isArray(c.attributes) ? c.attributes.map(normAttr).filter(Boolean) : []),
              operations: (Array.isArray(c.operations) ? c.operations.map(normOp).filter(Boolean) : []),
              loc: c.loc || undefined,
              size: c.size || undefined,
            });
            continue;
          }

          // Ya existe: fusionar sin perder
          if (Array.isArray(c.attributes) && c.attributes.length) {
            const mergedAttrs = mergeByName(exists.attributes, c.attributes, normAttr);
            m.setDataProperty(exists, "attributes", mergedAttrs);
          }
          if (Array.isArray(c.operations) && c.operations.length) {
            const mergedOps = mergeByName(exists.operations, c.operations, normOp);
            m.setDataProperty(exists, "operations", mergedOps);
          }

          // Actualiza sólo si vienen definidos (no pisar con undefined)
          if (typeof c.stereotype === "string") m.setDataProperty(exists, "stereotype", c.stereotype);
          if (typeof c.abstract === "boolean") m.setDataProperty(exists, "abstract", !!c.abstract);
          if (c.loc) m.setDataProperty(exists, "loc", c.loc);
          if (c.size) m.setDataProperty(exists, "size", c.size);
        }
      }

      // ===== Relaciones =====
      if (op.type === "relate" && Array.isArray(op.relations)) {
        for (const r of op.relations) {
          if (!r || !r.from || !r.to) continue;
          const from = String(r.from).trim();
          const to = String(r.to).trim();
          const category = r.type || "association";

          if (!m.findNodeDataForKey(from))
            m.addNodeData({ key: from, category: "class", name: from });
          if (!m.findNodeDataForKey(to))
            m.addNodeData({ key: to, category: "class", name: to });

          if (!hasLink(d, from, to, category)) {
            m.addLinkData({
              key: `${from}->${to}:${category}`,
              from,
              to,
              category,
              fromMultiplicity: r.fromMultiplicity || r.mFrom || "",
              toMultiplicity: r.toMultiplicity || r.mTo || "",
              label: r.label || "",
            });
          }
        }
      }

      // ===== Eliminar clases =====
      if (op.type === "delete_classes") {
        const list =
          (Array.isArray(op.names) && op.names) ||
          (Array.isArray(op.classes) && op.classes) ||
          (typeof op.name === "string" && [op.name]) ||
          (typeof op.class === "string" && [op.class]) ||
          [];
        for (const name of list) {
          removeClassAndLinks(m, name);
        }
      }

      // ===== Eliminar atributos de una clase =====
      if (op.type === "delete_attributes") {
        const className =
          (typeof op.className === "string" && op.className) ||
          (typeof op.class === "string" && op.class) ||
          (typeof op.name === "string" && op.name) ||
          "";

        const attributes =
          (Array.isArray(op.attributes) && op.attributes) ||
          (Array.isArray(op.names) && op.names) ||
          [];

        if (className && attributes.length) {
          removeAttributesFromClass(m, className, attributes);
        }
      }
    }

    m.commitTransaction("ai upsert");
    if (d.nodes.count > 0) d.zoomToFit();
  }

  // Reemplaza por completo el modelo actual (y mantiene todo el ciclo de guardado)
  function replaceModel(nextModelObj) {
    if (!diagram) return;
    const obj = normalizeGoJsModel(nextModelObj || {});

    const wasAnim = diagram.animationManager.isEnabled;
    diagram.animationManager.isEnabled = false;

    isApplyingFromJsonRef.current = true;
    const prev = initialLoadedRef.current;
    initialLoadedRef.current = false;

    diagram.model = go.Model.fromJson(obj);
    if (diagram.nodes.count > 0) diagram.zoomToFit();

    initialLoadedRef.current = prev;
    isApplyingFromJsonRef.current = false;
    diagram.animationManager.isEnabled = wasAnim;

    const pretty = JSON.stringify(obj, null, 2);
    lastAppliedJsonRef.current = pretty;
    setModelJson(pretty);

    // defensivo
    setLoading(false);
  }

  // ===== IA: recibe payload desde el modal (texto o imagen) =====
  async function handleAISend(payload) {
    if (!diagram) return;

    try {
      // 1) IMAGEN → generar modelo desde visión y reemplazar
      if (payload?.kind === "image" && payload.file) {
        const data = await analyzeImageToModel(payload.file); // {model} o {nodes,edges}
        const next =
          data?.model ? normalizeGoJsModel(data.model) : fromNodesEdges(data);
        replaceModel(next);
        setChatOpen(false);
        return;
      }

      // 2) TEXTO → enviar prompt + modelo actual (y id)
      const text = typeof payload === "string" ? payload : (payload?.text || "");
      if (!text) return;

      // modelo actual
      let current = {};
      try { current = JSON.parse(diagram.model.toJson()); } catch { current = {}; }

      const resp = await actOnDiagram({
        diagramId,
        prompt: text,
        model: normalizeGoJsModel(current),
      });

      aiRunIdPendingRef.current = resp?.aiRunId || null;

      if (resp?.model) {
        replaceModel(resp.model);
      } else {
        applyOps(diagram, resp);
        setLoading(false);
      }

      setChatOpen(false);
    } catch (err) {
      console.error("Error en actOnDiagram:", err);
      alert(err?.message || "No pude procesar la solicitud.");
    }
  }

  // ===== JSX =====
  return (
    <div
      style={{
        minHeight: "100vh",
        background: "#eef0f4",
        overflowY: "auto",
        display: "grid",
        placeItems: "start center",
      }}
    >
      <div
        ref={canvasCardRef}
        style={{
          ...PAGE_STYLE,
          position: "relative",
          background: "#fff",
          border: "1px solid #dde1e6",
          borderRadius: 6,
          boxShadow: "0 6px 18px rgba(0,0,0,0.08)",
          overflow: "hidden",
          margin: "48px 0 120px",
        }}
      >
        <ReactDiagram
          initDiagram={initDiagram}
          divClassName="w-100 h-100"
          style={{ width: "100%", height: "100%" }}
        />

        {/* Botón IA */}
        <button
          onClick={() => setChatOpen(true)}
          title="Generar con IA"
          aria-label="Abrir asistente de IA"
          style={{
            position: "fixed",
            top: fabPos.top,
            left: fabPos.left,
            display: fabPos.visible ? "block" : "none",
            width: 56,
            height: 56,
            borderRadius: "50%",
            border: "none",
            cursor: "pointer",
            boxShadow: "0 8px 20px rgba(0,0,0,.15)",
            fontSize: 22,
            fontWeight: 700,
            background: "#111827",
            color: "#fff",
            zIndex: 1000,
          }}
        >
          IA
        </button>

        {/* Modal de chat */}
        <AIChatModal open={chatOpen} onClose={() => setChatOpen(false)} onSend={handleAISend} />

        {/* Overlay loading */}
        {loading && (
          <div
            style={{
              position: "absolute",
              inset: 0,
              background: "rgba(255,255,255,.6)",
              display: "grid",
              placeItems: "center",
              fontSize: 16,
              fontWeight: 500,
              pointerEvents: "none",
            }}
          >
            Cargando diagrama…
          </div>
        )}
      </div>
    </div>
  );
}
