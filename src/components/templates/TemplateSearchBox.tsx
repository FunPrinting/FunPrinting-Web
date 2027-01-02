'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { Clock, Search, X } from 'lucide-react';
import { highlightParts } from '@/lib/templates/search';
import { addRecent, readRecent, writeRecent } from '@/lib/templates/recentSearches';
import { cn } from '@/lib/utils';
import { Input } from '@/components/ui/input';

interface Suggestion {
  id: string;
  name: string;
  highlight: Array<[number, number]>;
}
type Option = { kind: 'suggestion'; s: Suggestion } | { kind: 'recent'; q: string };

const DEBOUNCE_MS = 150;

/**
 * Search box with suggestions as you type (template names, matched part in bold) and recent
 * searches (this device) when empty. ARIA combobox: ↑/↓ move, Enter picks or searches,
 * Esc closes. "/" anywhere on the page focuses it.
 */
export function TemplateSearchBox({ value, onSearch, onClear }: { value: string; onSearch: (q: string) => void; onClear: () => void }) {
  const id = useId();
  const listId = `${id}-list`;
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(value);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [recent, setRecent] = useState<string[]>([]);

  // Follow the address (back button, shared link)
  useEffect(() => setText(value), [value]);
  useEffect(() => setRecent(readRecent()), []);

  useEffect(() => {
    const q = text.trim();
    if (!q) {
      setSuggestions([]);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/templates/suggest?q=${encodeURIComponent(q)}`, { signal: ctrl.signal })
        .then((r) => r.json())
        .then((d) => setSuggestions(Array.isArray(d.suggestions) ? d.suggestions.slice(0, 8) : []))
        .catch(() => undefined);
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [text]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      e.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const options: Option[] = text.trim() ? suggestions.map((s) => ({ kind: 'suggestion', s })) : recent.map((q) => ({ kind: 'recent', q }));
  const expanded = open && options.length > 0;

  const submit = (q: string) => {
    const query = q.trim();
    if (!query) return;
    const next = addRecent(readRecent(), query);
    writeRecent(next);
    setRecent(next);
    setText(query);
    setOpen(false);
    setActive(-1);
    inputRef.current?.blur();
    onSearch(query);
  };
  const choose = (o: Option) => submit(o.kind === 'recent' ? o.q : o.s.name);
  const removeRecent = (q: string) => {
    const next = readRecent().filter((x) => x !== q);
    writeRecent(next);
    setRecent(next);
    setActive(-1);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!expanded) return setOpen(true);
      const n = options.length;
      setActive((a) => (e.key === 'ArrowDown' ? (a + 1 >= n ? -1 : a + 1) : a - 1 < -1 ? n - 1 : a - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (expanded && active >= 0 && options[active]) choose(options[active]);
      else submit(text);
    } else if (e.key === 'Escape') {
      if (expanded) {
        e.preventDefault();
        setOpen(false);
        setActive(-1);
      }
    }
  };

  const optionId = (i: number) => `${id}-opt-${i}`;
  return (
    <div className="relative min-w-56 flex-1" role="search">
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <Input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-label="Search templates"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={expanded && active >= 0 ? optionId(active) : undefined}
        aria-keyshortcuts="/"
        autoComplete="off"
        enterKeyHint="search"
        placeholder="Search templates"
        className="pl-9 pr-9 [&::-webkit-search-cancel-button]:hidden"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      {text ? (
        <button
          type="button"
          aria-label="Clear search"
          className="absolute right-2 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setText('');
            setSuggestions([]);
            setActive(-1);
            inputRef.current?.focus();
            if (value) onClear();
          }}
        >
          <X className="size-4" aria-hidden />
        </button>
      ) : null}
      <div className={cn('absolute inset-x-0 top-full z-50 mt-1 overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-lg', !expanded && 'hidden')}>
        {expanded && !text.trim() ? <p className="px-3 pb-1 pt-2 text-xs font-medium text-muted-foreground">Recent searches</p> : null}
        <ul id={listId} role="listbox" aria-label={text.trim() ? 'Suggestions' : 'Recent searches'} className="max-h-80 overflow-y-auto py-1">
          {expanded
            ? options.map((o, i) => (
                <li
                  key={o.kind === 'recent' ? `r-${o.q}` : o.s.id}
                  id={optionId(i)}
                  role="option"
                  aria-selected={i === active}
                  className={cn('flex cursor-pointer items-center gap-3 px-3 py-2 text-sm', i === active && 'bg-accent text-accent-foreground')}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => choose(o)}
                >
                  {o.kind === 'recent' ? <Clock className="size-4 shrink-0 text-muted-foreground" aria-hidden /> : <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
                  <span className="min-w-0 flex-1 truncate">
                    {o.kind === 'recent'
                      ? o.q
                      : highlightParts(o.s.name, o.s.highlight ?? []).map((p, j) => (p.bold ? <b key={j} className="font-semibold">{p.text}</b> : <span key={j}>{p.text}</span>))}
                  </span>
                  {o.kind === 'recent' ? (
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label={`Remove ${o.q} from recent searches`}
                      className="grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-background hover:text-foreground"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeRecent(o.q);
                      }}
                    >
                      <X className="size-3.5" aria-hidden />
                    </button>
                  ) : null}
                </li>
              ))
            : null}
        </ul>
      </div>
    </div>
  );
}
