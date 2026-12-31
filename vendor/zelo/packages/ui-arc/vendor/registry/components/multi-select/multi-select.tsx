"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { Variants } from "motion/react";
import { ChevronDown, X } from "lucide-react";
import { Fragment, useId, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { SearchField } from "../search-field/search-field";
import { motionTokens } from "@/lib/motion-tokens";
import styles from "./multi-select.module.css";

export interface MultiSelectOption {
  value: string;
  label: string;
  group?: string;
  detail?: string;
  disabled?: boolean;
}

export interface MultiSelectProps {
  label: string;
  options: MultiSelectOption[];
  value?: string[];
  defaultValue?: string[];
  onValueChange?: (value: string[]) => void;
  placeholder?: string;
  description?: string;
  maxVisible?: number;
  searchPlaceholder?: string;
  hint?: string;
  disabled?: boolean;
  className?: string;
}

const enter = motionTokens.ease.enter;
const standard = motionTokens.ease.standard;
/** Each chip sits in a slot whose width opens and collapses on a spring, so neighbours travel with it and nothing overlaps. */
const slot: Variants = {
  hidden: { width: 0, opacity: 0 },
  shown: { width: "auto", opacity: 1, transition: { width: motionTokens.spring.smooth, opacity: { duration: motionTokens.duration.fast, ease: enter } } },
  gone: { width: 0, opacity: 0, transition: { width: motionTokens.spring.smooth, opacity: { duration: 0.12, ease: standard } } },
};
/** The chip itself grows in from .9 with a soft blur and shrinks back as it leaves. */
const chip: Variants = {
  hidden: { scale: 0.9, filter: `blur(${motionTokens.blur.soft}px)` },
  shown: { scale: 1, filter: "blur(0px)", transition: { ...motionTokens.spring.snappy, filter: { duration: motionTokens.duration.standard, ease: enter } } },
  gone: { scale: 0.9, filter: `blur(${motionTokens.blur.subtle}px)`, transition: { duration: 0.14, ease: standard } },
};
/** Reduced motion keeps short crossfades; resting states match the moving variants so server and client markup agree. */
const fade: Variants = { hidden: { opacity: 0 }, shown: { opacity: 1, y: 0, filter: "blur(0px)", transition: { duration: motionTokens.duration.instant } }, gone: { opacity: 0, transition: { duration: motionTokens.duration.instant } } };
const slotFade: Variants = { hidden: { opacity: 0 }, shown: { width: "auto", opacity: 1, transition: { duration: motionTokens.duration.instant } }, gone: { opacity: 0, transition: { duration: motionTokens.duration.instant } } };
const chipStill: Variants = { hidden: { scale: 1, filter: "blur(0px)" }, shown: { scale: 1, filter: "blur(0px)" }, gone: { scale: 1, filter: "blur(0px)" } };
/** The overflow count rolls: a larger number rises from below, a smaller one drops from above. */
const roll: Variants = {
  hidden: (direction: number) => ({ opacity: 0, y: `${direction * 0.5}em`, filter: `blur(${motionTokens.blur.subtle}px)` }),
  shown: { opacity: 1, y: 0, filter: "blur(0px)", transition: { duration: motionTokens.duration.standard, ease: enter } },
  gone: (direction: number) => ({ opacity: 0, y: `${direction * -0.5}em`, filter: `blur(${motionTokens.blur.subtle}px)`, transition: { duration: 0.14, ease: standard } }),
};

/** A check that draws itself when an option is picked and retracts when it is removed. */
function CheckMark({ reduce }: { reduce: boolean | null }) {
  return <svg className={styles.check} width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <motion.path d="M4 12.5 9 17.5 20 6.5" initial={reduce ? { opacity: 0 } : { pathLength: 0, opacity: 0 }} animate={{ pathLength: 1, opacity: 1 }} exit={reduce ? { opacity: 0 } : { pathLength: 0, opacity: 0 }} transition={reduce ? { duration: motionTokens.duration.instant } : { pathLength: { duration: motionTokens.duration.standard, ease: enter }, opacity: { duration: 0.08 } }} />
  </svg>;
}

export function MultiSelect({ label, options, value, defaultValue = [], onValueChange, placeholder = "Select options", description, maxVisible = 2, searchPlaceholder, hint, disabled = false, className }: MultiSelectProps) {
  const id = useId();
  const labelId = `${id}-label`;
  const valueId = `${id}-value`;
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [internal, setInternal] = useState(defaultValue);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const term = query.trim().toLocaleLowerCase();
  const filtered = term ? options.filter(o => [o.label, o.group, o.detail].some(s => s?.toLocaleLowerCase().includes(term))) : options;
  const selected = value ?? internal;
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const labelFor = (item: string) => options.find((option) => option.value === item)?.label ?? item;
  const visible = selected.slice(0, maxVisible).map((item) => ({ value: item, label: labelFor(item) }));
  const remaining = Math.max(0, selected.length - visible.length);
  const [previousRemaining, setPreviousRemaining] = useState(remaining);
  const [countDirection, setCountDirection] = useState(1);
  if (previousRemaining !== remaining) { setPreviousRemaining(remaining); setCountDirection(remaining > previousRemaining ? 1 : -1); }

  const update = (next: string[]) => { if (value === undefined) setInternal(next); onValueChange?.(next); };
  const toggle = (option: MultiSelectOption) => {
    if (disabled || option.disabled) return;
    update(selectedSet.has(option.value) ? selected.filter((item) => item !== option.value) : [...selected, option.value]);
  };
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };
  const clear = () => { update([]); changeOpen(false); trigger.current?.focus(); };
  // Use the dialog's Radix focus stack. Escape closes only the topmost picker.
  const focusOption = (move: string) => {
    const items = Array.from(list.current?.querySelectorAll<HTMLButtonElement>('[role=option]:enabled') ?? []);
    if (!items.length) return;
    const index = items.findIndex(item => item === document.activeElement);
    const next = move === "Home" ? 0 : move === "End" ? items.length - 1 :
      move === "ArrowDown" ? (index + 1) % items.length : index <= 0 ? items.length - 1 : index - 1;
    items[next].focus({ preventScroll: true });
    items[next].scrollIntoView({ block: "nearest" });
  };
  const initialKey = useRef<string>("");
  const tabAway = useRef(false);
  const onKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    initialKey.current = event.key;
    changeOpen(true);
  };
  const navigate = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey) {
      // Continue from the field in form order, not from the portal at the end of the page.
      tabAway.current = true;
      trigger.current?.focus({ preventScroll: true });
      changeOpen(false);
      return;
    }
    const typing = event.target === search.current;
    if (typing && event.key === "Enter") {
      event.preventDefault();
      const first = filtered.find(item => !item.disabled);
      if (first) toggle(first);
    } else if (["ArrowUp", "ArrowDown"].includes(event.key) || (!typing && ["Home", "End"].includes(event.key))) {
      event.preventDefault();
      focusOption(event.key);
    } else if (!typing && search.current && event.key === "Backspace") {
      event.preventDefault();
      search.current.focus();
    }
  };
  const reduce = useReducedMotion();

  return <div className={[styles.field, className].filter(Boolean).join(" ")}>
    <span id={labelId} className={styles.label}>{label}{hint && <span className={styles.hint}>{hint}</span>}</span>
    <div className={styles.control}>
    <Popover.Root open={open} onOpenChange={changeOpen}>
    <Popover.Trigger asChild>
    <button type="button" ref={trigger} title={selected.map(labelFor).join("、") || undefined} className={`${styles.trigger} ${selected.length ? styles.hasClear : ""}`} disabled={disabled} aria-labelledby={`${labelId} ${valueId}`} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? `${id}-listbox` : undefined} onKeyDown={onKeyDown}>
      <span id={valueId} className={styles.srOnly}>{selected.length ? selected.map(labelFor).join(", ") : placeholder}</span>
      <span className={styles.value} aria-hidden="true">
        <AnimatePresence initial={false}>
          {visible.map((item) => <motion.span key={`chip-${item.value}`} className={styles.slot} data-short={item.label.length <= 2} variants={reduce ? slotFade : slot} initial="hidden" animate="shown" exit="gone"><motion.span className={styles.chip} variants={reduce ? chipStill : chip}>{item.label}</motion.span></motion.span>)}
          {remaining > 0 && <motion.span key="more" className={styles.slot} variants={reduce ? slotFade : slot} initial="hidden" animate="shown" exit="gone"><motion.span className={styles.more} variants={reduce ? chipStill : chip}>+<span className={styles.count}><AnimatePresence initial={false} custom={countDirection}><motion.span key={remaining} custom={countDirection} variants={reduce ? fade : roll} initial="hidden" animate="shown" exit="gone">{remaining}</motion.span></AnimatePresence></span></motion.span></motion.span>}
          {!selected.length && <motion.span key="placeholder" className={styles.placeholder} variants={fade} initial="hidden" animate="shown" exit="gone">{placeholder}</motion.span>}
        </AnimatePresence>
      </span>
      <ChevronDown className={styles.chevron} size={16} aria-hidden="true" />
    </button></Popover.Trigger>
    <AnimatePresence initial={false}>{selected.length > 0 && !disabled && <motion.button type="button" aria-label={`清空${label}`} className={styles.clear} onClick={clear}
      initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.6, filter: `blur(${motionTokens.blur.subtle}px)` }}
      animate={{ opacity: 1, scale: 1, filter: "blur(0px)", transition: reduce ? { duration: motionTokens.duration.instant } : { ...motionTokens.spring.snappy, opacity: { duration: motionTokens.duration.fast } } }}
      exit={{ opacity: 0, ...(reduce ? {} : { scale: 0.6, filter: `blur(${motionTokens.blur.subtle}px)` }), transition: { duration: motionTokens.duration.instant, ease: standard } }}
      whileTap={{ scale: reduce ? 1 : 0.96, transition: { duration: 0.1, ease: standard } }}><X size={14} aria-hidden="true" /></motion.button>}</AnimatePresence>
    <Popover.Portal>
      <Popover.Content role="presentation" className={styles.menu} align="start" sideOffset={5} collisionPadding={10}
        onKeyDown={navigate}
        onCloseAutoFocus={event => {
          if (tabAway.current) event.preventDefault();
          tabAway.current = false;
        }}
        onOpenAutoFocus={event => {
          event.preventDefault();
          if (initialKey.current) focusOption(initialKey.current);
          else if (search.current && !window.matchMedia("(pointer: coarse)").matches) search.current.focus({ preventScroll: true });
          else focusOption("Home");
          initialKey.current = "";
        }}>
        {searchPlaceholder && <div className={styles.search}>
          <SearchField label={searchPlaceholder} placeholder={searchPlaceholder} ref={search} value={query} onValueChange={setQuery} />
        </div>}
        <div id={`${id}-listbox`} ref={list} className={styles.list} role="listbox" aria-label={label} aria-multiselectable="true">
          {filtered.map((option, index) => <Fragment key={option.value}>
            {option.group && option.group !== filtered[index - 1]?.group && <div role="presentation" className={styles.group}>{option.group}</div>}
            <button type="button" role="option" tabIndex={-1} aria-selected={selectedSet.has(option.value)} disabled={option.disabled}
              className={styles.option} onClick={() => toggle(option)}>
              <span>{option.label}</span>
              {option.detail && <span className={styles.detail}>{option.detail}</span>}
              <AnimatePresence initial={false}>{selectedSet.has(option.value) && <CheckMark key="check" reduce={reduce} />}</AnimatePresence>
            </button>
          </Fragment>)}
        </div>
        {!filtered.length && <div role="status" className={styles.empty}>没有匹配的选项</div>}
      </Popover.Content>
    </Popover.Portal>
    </Popover.Root>
    </div>
    {description && <span className={styles.description}>{description}</span>}
  </div>;
}
