import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'

import { DepartureInput } from './DepartureInput'

function Harness({ initial = '2026-12-12T08:00' }: { initial?: string }) {
  const [value, setValue] = useState(initial)
  return (
    <>
      <DepartureInput value={value} onChange={setValue} zoneNote="(CST)" />
      <output>{value}</output>
      <button type="button" onClick={() => setValue('2026-12-13T06:00')}>
        preset
      </button>
    </>
  )
}

const date = () => screen.getByLabelText('Date')
const time = () => screen.getByLabelText('Time (24-hour)')

describe('DepartureInput', () => {
  it('is typed, not picked, and tidies the time on blur', async () => {
    render(<Harness />)
    await userEvent.clear(time())
    await userEvent.type(time(), '1530')
    await userEvent.tab()
    expect(time()).toHaveValue('15:30')
    expect(document.querySelector('output')).toHaveTextContent('2026-12-12T15:30')
  })

  it('tidies a slash-separated date', async () => {
    render(<Harness />)
    await userEvent.clear(date())
    await userEvent.type(date(), '2026/12/5')
    await userEvent.tab()
    expect(date()).toHaveValue('2026-12-05')
  })

  it('flags a date that does not exist', async () => {
    render(<Harness />)
    await userEvent.clear(date())
    await userEvent.type(date(), '2026-02-30')
    expect(date()).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText(/does not exist/)).toBeInTheDocument()
  })

  it('shows values set from outside (a shared link, Back/Forward)', async () => {
    render(<Harness />)
    await userEvent.click(screen.getByText('preset'))
    expect(date()).toHaveValue('2026-12-13')
    expect(time()).toHaveValue('06:00')
  })
})
