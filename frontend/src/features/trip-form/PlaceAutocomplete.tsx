import { useId, useState } from 'react'

import { usePlaceSuggestions } from '../../api/hooks'
import type { Place } from '../../api/types'

interface Props {
  label: string
  value: Place | null
  onChange: (place: Place | null) => void
  placeholder?: string
}

/** ARIA combobox: type to search, arrows to move, Enter to pick, Escape to close.
 * `value` can also change from outside (map click, dragged pin); the text follows it. */
export function PlaceAutocomplete({ label, value, onChange, placeholder }: Props) {
  const id = useId()
  const [text, setText] = useState(value?.label ?? '')
  const [syncedValue, setSyncedValue] = useState(value)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const { suggestions, isSearching, isError } = usePlaceSuggestions(open ? text : '')

  // `syncedValue` is the last value this field reported (or adopted). Any other value came
  // from outside (swap, map click, dragged pin), so the text follows it, including when it
  // is cleared. React's "adjust state when a prop changes" pattern.
  if (value !== syncedValue) {
    setSyncedValue(value)
    setText(value?.label ?? '')
  }

  const emit = (place: Place | null) => {
    setSyncedValue(place)
    onChange(place)
  }

  const pick = (place: Place) => {
    emit(place)
    setText(place.label)
    setOpen(false)
  }

  const listId = `${id}-list`
  const showList = open && text.trim().length >= 2
  return (
    <div className="field combobox">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showList && suggestions[active] ? `${id}-opt-${active}` : undefined}
        autoComplete="off"
        maxLength={120}
        placeholder={placeholder}
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          setOpen(true)
          setActive(0)
          if (value) emit(null) // typed text no longer matches the picked place
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(e) => {
          if (!showList) return
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setActive((a) => Math.min(a + 1, suggestions.length - 1))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setActive((a) => Math.max(a - 1, 0))
          } else if (e.key === 'Enter' && suggestions[active]) {
            e.preventDefault()
            pick(suggestions[active])
          } else if (e.key === 'Escape') {
            setOpen(false)
          }
        }}
      />
      {showList && (
        <ul id={listId} role="listbox" className="combobox__list">
          {isSearching && suggestions.length === 0 && <li className="combobox__hint">Searching…</li>}
          {isError && !isSearching && <li className="combobox__hint">Search unavailable. Try again.</li>}
          {!isSearching && !isError && suggestions.length === 0 && (
            <li className="combobox__hint">No places found in the US or Canada.</li>
          )}
          {suggestions.map((s, i) => (
            <li
              key={`${s.label}-${s.lat}-${s.lon}`}
              id={`${id}-opt-${i}`}
              role="option"
              aria-selected={i === active}
              className={i === active ? 'is-active' : undefined}
              onMouseDown={(e) => {
                e.preventDefault()
                pick(s)
              }}
              onMouseEnter={() => setActive(i)}
            >
              <span className="combobox__label">{s.label}</span>
              <span className="combobox__kind">{s.kind}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
