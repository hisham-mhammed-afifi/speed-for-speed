import { useEffect, useState } from 'react'
import { PLAYER_CARS } from '../../game/data/cars'
import { dayCarIndex, todayUtc } from '../../game/daily/getaway'
import { engine } from '../../game/engine'
import { useGameStore } from '../../store'
import type { BoardRow } from '../../game/daily/getaway'

const money = (n: number) => '$' + Math.floor(n).toLocaleString()
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

export function BoardRows({ rows, mine, max = 5 }: { rows: BoardRow[]; mine: string | undefined; max?: number }) {
  if (!rows.length) return <div className="gw-empty">Nobody has escaped yet today. Be the first.</div>
  return (
    <div className="gw-rows">
      {rows.slice(0, max).map((r) => (
        <div key={r.pid} className={r.pid === mine ? 'gw-row me' : 'gw-row'}>
          <b>{r.rank}</b>
          <span>{r.name}</span>
          <em>{money(r.bounty)}</em>
          <small>{mmss(r.time)}</small>
        </div>
      ))}
    </div>
  )
}

/** The title screen's "Getaway of the Day" card: today's car, the board, and a Play button. */
export function GetawayCard() {
  const gw = useGameStore((s) => s.getaway)
  const ready = useGameStore((s) => s.vehiclesReady)
  const [nick, setNick] = useState('')
  const [nickError, setNickError] = useState(false)
  const [busy, setBusy] = useState(false)
  const car = PLAYER_CARS[dayCarIndex(todayUtc())]

  useEffect(() => {
    void engine.refreshGetaway()
    const again = () => void engine.refreshGetaway()
    addEventListener('online', again)
    return () => removeEventListener('online', again)
  }, [])

  const save = async () => setNickError(!(await engine.setNickname(nick)))
  const play = async () => {
    setBusy(true)
    await engine.startDaily()
    setBusy(false)
  }
  const board = gw.board
  const week = board?.weekTop[0]

  return (
    <div className="gw">
      <div className="gw-head">
        <b>Getaway of the Day</b>
        <span>{board?.total ? `${board.total} escaped today` : 'same car, same start, for everyone'}</span>
      </div>
      <div className="gw-body">
        <div className="gw-car">
          <img src={import.meta.env.BASE_URL + (car.side ?? car.file)} alt={car.name} decoding="async" />
          <small>Today: {car.name}</small>
        </div>
        <div className="gw-side">
          {gw.me ? (
            <>
              <BoardRows rows={board?.top ?? []} mine={gw.me.pid} max={3} />
              <div className="gw-me">
                {board?.me ? (
                  <>
                    You: #{board.me.rank} &middot; {money(board.me.bounty)}
                  </>
                ) : (
                  <>Escape once to get on the board</>
                )}
                {week && <span> &middot; this week: {week.name} {money(week.bounty)}</span>}
              </div>
            </>
          ) : (
            <div className="gw-nick">
              <label>
                Pick a nickname
                <input value={nick} maxLength={16} placeholder="3-16 letters or digits" onChange={(e) => setNick(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void save()} />
              </label>
              <button onClick={() => void save()}>Save</button>
              {nickError && <small className="bad">3-16 letters, digits and spaces, please.</small>}
            </div>
          )}
        </div>
      </div>
      <div className="gw-foot">
        <button className="primary" disabled={!gw.me || busy || !ready} onClick={() => void play()}>
          {!ready ? 'Loading...' : gw.offline ? 'Play (offline, unranked)' : 'Play the Getaway'}
        </button>
        {gw.pending > 0 && <small>{gw.pending} run{gw.pending > 1 ? 's' : ''} waiting to be sent</small>}
        {gw.offline && <small>Leaderboard unreachable{board ? ': showing the last board' : ''}</small>}
      </div>
    </div>
  )
}
