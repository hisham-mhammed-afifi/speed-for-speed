import { useState } from 'react'
import { todayUtc } from '../../game/daily/getaway'
import { engine } from '../../game/engine'
import { useGameStore } from '../../store'
import { BoardRows } from './GetawayCard'

const money = (n: number) => '$' + Math.floor(n).toLocaleString()

async function share(text: string, url: string): Promise<'shared' | 'copied' | 'failed'> {
  try {
    if (navigator.share) {
      await navigator.share({ title: 'HEATLINE: Getaway of the Day', text, url })
      return 'shared'
    }
    await navigator.clipboard.writeText(`${text} ${url}`)
    return 'copied'
  } catch {
    return 'failed'
  }
}

/** The result of a Getaway of the Day run: where it puts you, the gap to the next place, the top of the board, Try again and Share. */
export function GetawayResult({ kind, bounty }: { kind: 'escaped' | 'busted' | 'wrecked'; bounty: number }) {
  const gw = useGameStore((s) => s.getaway)
  const r = gw.result
  const board = gw.board
  const [today] = useState(() => todayUtc())
  const date = board?.date ?? today

  const rankLine =
    r.phase === 'sending' ? (
      'Sending to the leaderboard...'
    ) : r.phase === 'ranked' ? (
      <>
        <b>#{r.rank}</b> of {r.total} today
        {r.improved === false && <small> (your best today is {money(r.best?.bounty ?? 0)})</small>}
      </>
    ) : r.phase === 'queued' ? (
      'No connection: your escape is saved and will be sent when you are back online.'
    ) : r.phase === 'unranked' ? (
      'Played offline, so this run is not ranked.'
    ) : r.phase === 'rejected' ? (
      `The leaderboard refused this run (${r.error}).`
    ) : kind !== 'escaped' ? (
      'Only an escape scores. Get away to go on the board.'
    ) : null

  const gap =
    r.phase === 'ranked' && r.ahead ? (
      <div className="gw-gap">
        {money(Math.max(1, r.ahead.bounty - (r.best?.bounty ?? 0) + 1))} behind <b>{r.ahead.name}</b>
      </div>
    ) : r.phase === 'ranked' && r.rank === 1 ? (
      <div className="gw-gap top">You are in front today</div>
    ) : null

  const onShare = async () => {
    const best = r.best?.bounty ?? bounty
    const text = r.rank ? `I escaped with ${money(best)} (#${r.rank}) in HEATLINE's Getaway of the Day. Beat me!` : `Try HEATLINE's Getaway of the Day.`
    await share(text, `${location.origin}/?getaway=${date}`)
  }

  return (
    <div className="gw-result">
      <div className="gw-rank">{rankLine}</div>
      {gap}
      <BoardRows rows={board?.top ?? []} mine={gw.me?.pid} max={8} />
      <div className="menu row">
        <button className="primary" onClick={() => engine.restart()}>
          Try again
        </button>
        {kind === 'escaped' && <button onClick={() => void onShare()}>Share</button>}
        <button onClick={() => engine.toTitle()}>Menu</button>
      </div>
    </div>
  )
}
