import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export default function AIChatModal({ open, onClose, onSend, initialPos }) {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const textareaRef = useRef(null);
  const fileInputRef = useRef(null);
  const [imageFile, setImageFile] = useState();
  const [dragOver, setDragOver] = useState(false);

  // Tipos aceptados
  const acceptTypes = ["image/png", "image/jpeg", "image/jpg", "image/webp"];
  const setFileIfOk = (f) => {
    if (!f) return;
    if (!acceptTypes.includes(f.type)) { setError("Formato no soportado (PNG/JPG/WEBP)."); return; }
    if (f.size > 8 * 1024 * 1024) { setError("La imagen supera 8MB."); return; }
    setError(""); setImageFile(f);
  };

  // Posición/flotante/drag
  const panelRef = useRef(null);
  const dragRef = useRef({ dragging: false, startX: 0, startY: 0, left: 0, top: 0 });
  const [pos, setPos] = useState(() => {
    const x = initialPos?.left ?? window.innerWidth / 2 - 220;
    const y = initialPos?.top ?? window.innerHeight / 3;
    return { left: Math.max(8, x), top: Math.max(8, y) };
  });

  useEffect(() => {
    if (open) setTimeout(() => textareaRef.current?.focus(), 0);
    else { setInput(""); setBusy(false); setError(""); setImageFile(undefined); }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => { if (e.key === "Escape" && !busy) onClose?.(); };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [open, busy, onClose]);

  useEffect(() => {
    const onMove = (e) => {
      if (!dragRef.current.dragging) return;
      const dx = e.clientX - dragRef.current.startX;
      const dy = e.clientY - dragRef.current.startY;
      setPos({ left: Math.max(8, dragRef.current.left + dx), top: Math.max(8, dragRef.current.top + dy) });
    };
    const onUp = () => (dragRef.current.dragging = false);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
  }, []);

  if (!open) return null;

  const examples = [
    `Crea clase Usuario(id int, nombre string, email string)`,
    `Crea clases Producto(nombre string, precio float) y Categoria(nombre)`,
    `Relaciona Usuario y Pedido (1 a N).`,
    `Elimina clase Usuario`,
    `Elimina atributos email y edad de la clase Usuario`, // ⬅️ nuevo ejemplo
  ];

  // Pegar/DnD imagen
  const onPaste = (e) => {
    if (busy) return;
    const item = Array.from(e.clipboardData?.items || []).find((i) => i.type.startsWith("image/"));
    if (item) { e.preventDefault(); setFileIfOk(item.getAsFile()); }
  };
  const onDrop = (e) => {
    e.preventDefault(); e.stopPropagation(); setDragOver(false);
    if (busy) return;
    setFileIfOk(e.dataTransfer?.files?.[0]);
  };
  const onDragOver = (e) => { e.preventDefault(); setDragOver(true); };
  const onDragLeave = () => setDragOver(false);

  const submit = async (e) => {
    e?.preventDefault();
    if (busy) return;

    try {
      setBusy(true); setError("");

      if (imageFile) {
        await onSend?.({ kind: "image", file: imageFile });
        setImageFile(undefined);
      } else {
        const text = input.trim();
        if (!text) return;
        await onSend?.({ kind: "text", text });
        setInput("");
      }
    } catch (err) {
      const msg = (err && (err.message || err.toString())) || "No pude procesar la solicitud.";
      setError(msg);
    } finally {
      setBusy(false);
      textareaRef.current?.focus();
    }
  };

  const onKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(e); }
  };

  const headerMouseDown = (e) => {
    const rect = panelRef.current.getBoundingClientRect();
    dragRef.current = { dragging: true, startX: e.clientX, startY: e.clientY, left: rect.left, top: rect.top };
  };

  const wrapper = (
    <div style={{ position: "fixed", inset: 0, pointerEvents: "none", zIndex: 1000 }}>
      <div
        ref={panelRef}
        style={{
          position: "absolute",
          left: pos.left, top: pos.top, width: 460, maxWidth: "96vw",
          background: "#fff", borderRadius: 12, boxShadow: "0 12px 30px rgba(0,0,0,.18)",
          overflow: "hidden", fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif",
          pointerEvents: "auto", userSelect: "none",
        }}
      >
        <div
          onMouseDown={headerMouseDown}
          style={{ padding: "10px 12px", borderBottom: "1px solid #eee", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, cursor: "move" }}
        >
          <strong style={{ fontSize: 14, userSelect: "none" }}>Asistente IA del diagrama</strong>
          <button onClick={() => !busy && onClose?.()} disabled={busy}
            style={{ border: 0, background: "transparent", fontSize: 18, cursor: busy ? "not-allowed" : "pointer", opacity: busy ? 0.5 : 1, lineHeight: 1 }}>
            ×
          </button>
        </div>

        <form
          onSubmit={submit} onPaste={onPaste} onDrop={onDrop} onDragOver={onDragOver} onDragLeave={onDragLeave}
          style={{ padding: 12, userSelect: "text", border: dragOver ? "2px dashed #2563eb" : "2px dashed transparent", borderRadius: 10 }}
        >
          <div style={{ fontSize: 11, color: "#6b7280", marginBottom: 8 }}>
            Adjunta/pega/arrastra una imagen (PNG/JPG/WEBP) o escribe un prompt.
          </div>

          {imageFile ? (
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8, fontSize: 12, background: "#f1f5f9",
                          border: "1px solid #e2e8f0", padding: "6px 8px", borderRadius: 8 }}>
              <span>📷 {imageFile.name} ({Math.round(imageFile.size/1024)} KB)</span>
              <button type="button" onClick={() => setImageFile(undefined)} disabled={busy}
                      style={{ marginLeft: "auto", border: "1px solid #e5e7eb", background: "#fff", borderRadius: 6, padding: "3px 8px" }}>
                Quitar
              </button>
            </div>
          ) : (
            <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
              <input ref={fileInputRef} type="file" accept="image/*" hidden onChange={(e)=> setFileIfOk(e.target.files?.[0])}/>
              <button type="button" onClick={() => fileInputRef.current?.click()} disabled={busy}
                      style={{ border: "1px solid #e5e7eb", background: "#f9fafb", borderRadius: 8, padding: "6px 10px", fontSize: 12 }}>
                Adjuntar imagen
              </button>
              <span style={{ fontSize: 12, color: "#6b7280", alignSelf: "center" }}>o pega / arrastra aquí</span>
            </div>
          )}

          <div style={{ fontSize: 11, color: "#6b7280", marginBottom: 8 }}>
            Ejemplos:&nbsp;
            {examples.map((ex, i) => (
              <button key={i} type="button" onClick={() => setInput(ex)} disabled={busy}
                style={{ border: "1px solid #e5e7eb", background: "#f9fafb", borderRadius: 999, padding: "2px 8px", marginRight: 6, marginBottom: 6, fontSize: 11 }}>
                {ex.length > 36 ? ex.slice(0, 36) + "…" : ex}
              </button>
            ))}
          </div>

          <textarea
            ref={textareaRef}
            rows={4}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Escribe qué quieres crear, relacionar o eliminar… (Enter envía, Shift+Enter = nueva línea)"
            style={{ width: "100%", padding: 10, borderRadius: 8, border: "1px solid #e5e7eb", outline: "none", resize: "vertical",
                     fontFamily: "inherit", fontSize: 13, minHeight: 96, maxHeight: 240 }}
          />

          {error && (
            <div role="alert" style={{ marginTop: 8, color: "#b91c1c", background: "#fee2e2", border: "1px solid #fecaca", borderRadius: 8, padding: "8px 10px", fontSize: 12 }}>
              {error}
            </div>
          )}

          <div style={{ marginTop: 10, display: "flex", gap: 8, justifyContent: "flex-end", alignItems: "center" }}>
            <button type="button" onClick={() => !busy && onClose?.()} disabled={busy}
                    style={{ padding: "7px 10px", background: "#f3f4f6", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 13 }}>
              Cerrar
            </button>
            <button type="submit" disabled={busy || (!input.trim() && !imageFile)}
                    style={{ padding: "7px 12px", background: "#111827", color: "#fff", border: "1px solid #111827", borderRadius: 8, minWidth: 110, fontSize: 13 }}>
              {busy ? "Generando…" : (imageFile ? "Leer imagen" : "Generar")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );

  return createPortal(wrapper, document.body);
}
