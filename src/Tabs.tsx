import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

interface Props<T extends string> {
  items: { id: T; label: ReactNode }[];
  value: T;
  onChange: (id: T) => void;
  label: string;
  /** Prefijo de los ids de cada pestaña, para enlazar el tabpanel con aria-labelledby. */
  idPrefix?: string;
  className?: string;
  /** Contenido extra a la derecha (por ejemplo, el selector de vista). */
  children?: ReactNode;
}

/**
 * El fondo de la opción activa en un selector: se desliza de una a otra. Va adentro del contenedor (con la clase
 * `glide`), que marca la opción elegida con `active`; `on` cambia cuando cambia la elegida.
 */
export function Glider({ on }: { on: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const root = el?.parentElement;
    if (!el || !root) return;
    const place = () => {
      const target = root.querySelector<HTMLElement>(":scope > .active");
      el.style.opacity = target ? "1" : "0";
      if (!target) return;
      el.style.width = `${target.offsetWidth}px`;
      el.style.height = `${target.offsetHeight}px`;
      el.style.transform = `translate(${target.offsetLeft}px, ${target.offsetTop}px)`;
    };
    place();
    // La primera ubicación no se anima: aparece ya en su lugar.
    const frame = requestAnimationFrame(() => (el.dataset.ready = "true"));
    const ro = new ResizeObserver(place);
    ro.observe(root);
    for (const child of root.children) if (child !== el) ro.observe(child);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
    };
  }, [on]);
  return <span ref={ref} className="glider" data-on={on} aria-hidden="true" />;
}

/** Pestañas con un indicador que se desliza hasta la activa. */
export default function Tabs<T extends string>({ items, value, onChange, label, idPrefix, className, children }: Props<T>) {
  const list = useRef<HTMLDivElement>(null);
  const [bar, setBar] = useState<{ x: number; w: number } | null>(null);
  const [ready, setReady] = useState(false);
  const ids = items.map((t) => t.id).join("\n");

  useLayoutEffect(() => {
    const root = list.current;
    if (!root) return;
    const measure = () => {
      const el = root.querySelector<HTMLElement>('[aria-selected="true"]');
      const next = el ? { x: el.offsetLeft, w: el.offsetWidth } : null;
      setBar((prev) => (prev && next && prev.x === next.x && prev.w === next.w ? prev : next));
    };
    measure();
    // Las fuentes cargan después y las etiquetas pueden cambiar (un contador): se vuelve a medir con cada tamaño.
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    root.querySelectorAll('[role="tab"]').forEach((el) => ro.observe(el));
    return () => ro.disconnect();
  }, [value, ids]);

  // La primera ubicación no se anima: el indicador aparece ya en su lugar.
  useLayoutEffect(() => {
    if (bar && !ready) requestAnimationFrame(() => setReady(true));
  }, [bar, ready]);

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const i = items.findIndex((t) => t.id === value);
    const next = items[(i + (e.key === "ArrowRight" ? 1 : items.length - 1)) % items.length];
    if (!next) return;
    onChange(next.id);
    list.current?.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus();
  };

  return (
    <div ref={list} className={["tabs", className].filter(Boolean).join(" ")} role="tablist" aria-label={label} onKeyDown={onKey}>
      {items.map((t) => (
        <button
          key={t.id}
          role="tab"
          data-tab={t.id}
          id={idPrefix ? `${idPrefix}-${t.id}` : undefined}
          aria-selected={t.id === value}
          tabIndex={t.id === value ? 0 : -1}
          className={t.id === value ? "tab active" : "tab"}
          onClick={() => onChange(t.id)}
        >
          {t.label}
        </button>
      ))}
      {bar && (
        <span
          className={ready ? "tab-bar animate" : "tab-bar"}
          style={{ transform: `translateX(${bar.x}px)`, width: bar.w }}
          aria-hidden="true"
        />
      )}
      {children}
    </div>
  );
}
