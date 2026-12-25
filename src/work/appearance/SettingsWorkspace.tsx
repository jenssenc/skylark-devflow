/** Section navigation keeps draft forms mounted. It changes presentation only; each section owns its save contract. */
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import { usePrefersReducedMotion } from "@admin/lib/usePrefersReducedMotion";
import { ADMIN_SETTINGS_METRICS } from "@admin/app/designTokens";
import styles from "./SettingsWorkspace.module.css";

export interface SettingsSection {
  key: string;
  label: string;
  description?: string;
  icon?: ReactNode;
  content: ReactNode;
}
export function SettingsWorkspace({
  sections,
  value,
  onChange,
  variant = "tabs",
  layout = "auto",
}: {
  sections: SettingsSection[];
  value?: string;
  onChange?: (key: string) => void;
  variant?: "sidebar" | "tabs";
  layout?: "auto" | "compact";
}) {
  const uid = useId();
  const root = useRef<HTMLDivElement>(null);
  const navigation = useRef<HTMLElement>(null);
  const [compact, setCompact] = useState(false);
  const isCompact = layout === "compact" || compact;
  const reduced = usePrefersReducedMotion();
  const [internal, setInternal] = useState(sections[0]?.key);
  const active = sections.some(s => s.key === (value ?? internal)) ? (value ?? internal) : sections[0]?.key;
  const activeSection = sections.find(s => s.key === active) ?? sections[0];
  const tabsMode = variant === "tabs";
  const select = (key: string) => { setInternal(key); onChange?.(key); };
  useLayoutEffect(() => {
    const host = root.current;
    if (!host) return;
    const measure = () => setCompact(host.clientWidth <= ADMIN_SETTINGS_METRICS.compactAt);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const nav = navigation.current;
    const selected = nav?.querySelector<HTMLElement>('[aria-selected="true"]');
    if ((!tabsMode && !isCompact) || !nav || !selected) return;
    const reveal = () => {
      if (!nav.clientWidth) return;
      const frame = nav.getBoundingClientRect(), item = selected.getBoundingClientRect();
      const inset = parseFloat(getComputedStyle(nav).paddingInlineStart) || 0;
      const delta = item.left < frame.left + inset ? item.left - frame.left - inset
        : item.right > frame.right - inset ? item.right - frame.right + inset : 0;
      if (Math.abs(delta) > 1) nav.scrollBy({ left: delta, behavior: "instant" });
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(nav); observer.observe(selected);
    return () => observer.disconnect();
  }, [active, isCompact, tabsMode]);

  const handleKeyDown = (index: number, event: React.KeyboardEvent) => {
    const next = event.key === "Home" ? 0
      : event.key === "End" ? sections.length - 1
      : ["ArrowDown", "ArrowRight"].includes(event.key) ? (index + 1) % sections.length
      : ["ArrowUp", "ArrowLeft"].includes(event.key) ? (index - 1 + sections.length) % sections.length
      : undefined;
    if (next === undefined) return;
    event.preventDefault();
    select(sections[next].key);
    const target = document.getElementById(`${uid}-tab-${sections[next].key}`);
    target?.focus();
    target?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  return <div ref={root} className={tabsMode ? styles.tabsWorkspace : styles.workspace} data-compact={isCompact || undefined}>
    {tabsMode ? <div className={styles.tabsHeader}>
      <nav ref={navigation} className={styles.tabsNav} role="tablist" aria-label="设置分区" aria-orientation="horizontal">
        {sections.map((section, index) => <button key={section.key} type="button" role="tab"
          id={`${uid}-tab-${section.key}`} aria-controls={`${uid}-panel-${section.key}`}
          aria-selected={active === section.key} tabIndex={active === section.key ? 0 : -1}
          onClick={() => select(section.key)} onKeyDown={event => handleKeyDown(index, event)}>
          <span>{section.label}</span>
          {active === section.key && <motion.span className={styles.tabBar} layoutId={`${uid}-tab-bar`}
            transition={reduced ? { duration: 0 } : { type: "spring", stiffness: 420, damping: 38 }} />}
        </button>)}
      </nav>
      {activeSection?.description && <span className={styles.tabScope}>{activeSection.icon}{activeSection.description}</span>}
    </div> : <nav ref={navigation} className={styles.nav} role="tablist" aria-label="设置分区" aria-orientation={isCompact ? "horizontal" : "vertical"}>
      {sections.map((section, index) => <button key={section.key} type="button" role="tab"
        id={`${uid}-tab-${section.key}`} aria-controls={`${uid}-panel-${section.key}`}
        aria-selected={active === section.key} tabIndex={active === section.key ? 0 : -1}
        onClick={() => select(section.key)} onKeyDown={event => handleKeyDown(index, event)}>
        {active === section.key && <motion.span className={styles.active} layoutId={`${uid}-active`}
          transition={reduced ? { duration: 0 } : { type: "spring", stiffness: 420, damping: 38 }} />}
        <span className={styles.label}>{section.label}{section.description && <small>{section.description}</small>}</span>
      </button>)}
    </nav>}
    <div className={styles.content}>
      {sections.map(section => <section key={section.key} data-settings-panel={section.key}
        id={`${uid}-panel-${section.key}`} role="tabpanel" aria-labelledby={`${uid}-tab-${section.key}`}
        hidden={active !== section.key} className={styles.panel}>{section.content}</section>)}
    </div>
  </div>;
}
