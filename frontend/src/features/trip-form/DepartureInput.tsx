import { type ReactNode, useId } from 'react'

import { normalizeDateText, normalizeTimeText, zonedInputToDate } from '../../lib/time'

interface Props {
  /** "YYYY-MM-DDTHH:MM", wall-clock time at the origin (may be incomplete while typing). */
  value: string
  onChange: (value: string) => void
  /** Rendered after the label, e.g. "(origin time, CST)". */
  zoneNote: ReactNode
}

/**
 * Departure as two typed fields: an unambiguous date (YYYY-MM-DD) and a 24-hour time. Common
 * variants ("2026/12/5", "1530", "9:5") are tidied when the field loses focus.
 */
export function DepartureInput({ value, onChange, zoneNote }: Props) {
  const id = useId()
  const split = value.indexOf('T')
  const date = split >= 0 ? value.slice(0, split) : value
  const time = split >= 0 ? value.slice(split + 1) : ''
  const emit = (d: string, t: string) => onChange(`${d}T${t}`)
  // Only judge complete-looking input, so typing is not interrupted by an error.
  const looksComplete = /^\d{4}-\d{2}-\d{2}$/.test(date) && /^\d{2}:\d{2}$/.test(time)
  const invalid = looksComplete && zonedInputToDate(value, 'UTC') === null
  const errorId = `${id}-error`

  return (
    <fieldset className="departure">
      <legend>Departure {zoneNote}</legend>
      <div className="departure__fields">
        <label className="departure__field">
          <span className="visually-hidden">Date</span>
          <input
            type="text"
            inputMode="numeric"
            autoComplete="off"
            placeholder="YYYY-MM-DD"
            maxLength={10}
            value={date}
            onChange={(e) => emit(e.target.value, time)}
            onBlur={(e) => emit(normalizeDateText(e.target.value), time)}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? errorId : undefined}
          />
        </label>
        <label className="departure__field departure__field--time">
          <span className="visually-hidden">Time (24-hour)</span>
          <input
            type="text"
            inputMode="numeric"
            autoComplete="off"
            placeholder="HH:MM"
            maxLength={5}
            value={time}
            onChange={(e) => emit(date, e.target.value)}
            onBlur={(e) => emit(date, normalizeTimeText(e.target.value))}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? errorId : undefined}
          />
        </label>
      </div>
      {invalid && (
        <p id={errorId} className="departure__error">
          That date or time does not exist. Use YYYY-MM-DD and a 24-hour time.
        </p>
      )}
    </fieldset>
  )
}
