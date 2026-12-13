import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'

import type { Place } from '../../api/types'
import { PlaceAutocomplete } from './PlaceAutocomplete'

const dallas: Place = {
  label: 'Dallas, TX, USA',
  lat: 32.78,
  lon: -96.8,
  kind: 'city',
  tz: 'America/Chicago',
}

/** The field plus two buttons standing in for outside changes (swap, map click). */
function Harness() {
  const [value, setValue] = useState<Place | null>(dallas)
  return (
    <>
      <PlaceAutocomplete label="Origin" value={value} onChange={setValue} />
      <button type="button" onClick={() => setValue(null)}>
        clear from outside
      </button>
      <button
        type="button"
        onClick={() => setValue({ ...dallas, label: '2802 Hondo Avenue, Dallas, TX, USA' })}
      >
        set from outside
      </button>
    </>
  )
}

const renderField = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Harness />
    </QueryClientProvider>,
  )

describe('PlaceAutocomplete', () => {
  it('clears its text when the place is cleared from outside (e.g. swap)', async () => {
    renderField()
    const input = screen.getByLabelText('Origin')
    expect(input).toHaveValue('Dallas, TX, USA')
    await userEvent.click(screen.getByText('clear from outside'))
    expect(input).toHaveValue('')
  })

  it('follows a place set from outside (e.g. map click)', async () => {
    renderField()
    await userEvent.click(screen.getByText('set from outside'))
    expect(screen.getByLabelText('Origin')).toHaveValue('2802 Hondo Avenue, Dallas, TX, USA')
  })

  it('keeps what the user types (typing clears the picked place but not the text)', async () => {
    renderField()
    const input = screen.getByLabelText('Origin')
    await userEvent.clear(input)
    await userEvent.type(input, 'Mia')
    expect(input).toHaveValue('Mia')
  })

  it('says it is searching, not that nothing was found, until an answer arrives', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {})),
    )
    renderField()
    const input = screen.getByLabelText('Origin')
    await userEvent.clear(input)
    await userEvent.type(input, 'Mia')
    expect(screen.getByText('Searching…')).toBeInTheDocument()
    expect(screen.queryByText(/No places found/)).toBeNull()
    vi.unstubAllGlobals()
  })
})
