import { lazy, Suspense, useEffect } from 'react'
import { GameCanvas } from './ui/GameCanvas'
import { HudOverlay } from './ui/hud/HudOverlay'
import { LoadingScreen } from './ui/screens/LoadingScreen'
import { TitleScreen } from './ui/screens/TitleScreen'
import { useTouchMode } from './ui/touch/useTouchMode'
import { useGameStore } from './store'

// The screens that are only needed after the title are separate chunks: the first screen downloads less. Once the title is up and the browser is idle
// they are fetched anyway, so opening the garage or the pause menu never waits (and Suspense shows nothing while a chunk arrives, never a spinner).
const loaders = {
  CarSelect: () => import('./ui/screens/CarSelect').then((m) => ({ default: m.CarSelect })),
  HelpScreen: () => import('./ui/screens/HelpScreen').then((m) => ({ default: m.HelpScreen })),
  PauseMenu: () => import('./ui/screens/PauseMenu').then((m) => ({ default: m.PauseMenu })),
  ResultScreen: () => import('./ui/screens/ResultScreen').then((m) => ({ default: m.ResultScreen })),
  TouchControls: () => import('./ui/touch/TouchControls').then((m) => ({ default: m.TouchControls })),
}
const CarSelect = lazy(loaders.CarSelect)
const HelpScreen = lazy(loaders.HelpScreen)
const PauseMenu = lazy(loaders.PauseMenu)
const ResultScreen = lazy(loaders.ResultScreen)
const TouchControls = lazy(loaders.TouchControls)

export default function App() {
  useTouchMode()
  const screen = useGameStore((s) => s.screen)
  const touchActive = useGameStore((s) => s.touchActive)
  const inGame = screen === 'playing' || screen === 'paused' || screen === 'result'

  // the title is up: fetch the rest of the interface while nobody is looking
  useEffect(() => {
    if (screen !== 'title') return
    const run = () => Object.values(loaders).forEach((load) => void load())
    const idle = (window as Window & { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback
    if (idle) idle(run)
    else setTimeout(run, 1200)
  }, [screen === 'title']) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <GameCanvas />
      {inGame && <HudOverlay />}
      <Suspense fallback={null}>
        {screen === 'playing' && touchActive && <TouchControls />}
        <div className="ui">
          {screen === 'loading' && <LoadingScreen />}
          {screen === 'title' && <TitleScreen />}
          {screen === 'help' && <HelpScreen />}
          {screen === 'select' && <CarSelect />}
          {screen === 'paused' && <PauseMenu />}
          {screen === 'result' && <ResultScreen />}
        </div>
      </Suspense>
    </>
  )
}
