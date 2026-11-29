import { rng } from '../core/math'
import { CURVE_W, hermite, roadDist2 } from './curve'
import { CONTAINER_COLORS, LANE_OFFSET, PALETTES, RAMPS, RIVER_I, SIDEWALK, TILE } from './city'
import type { DistrictSeed, RGB, Tile } from './city'
import { hash3 } from './layout'
import type { LineSet } from './layout'
import { fitScale, LOTS, lotDims, lotRect, tileGrid } from './worldArt'
import type { Block, BlockDistrict, BlockRoad, Building, SuperBlock, BuildingKind, Jump, LotPlacement, PropSpot, Rect, StaticRec, Tree, Tunnel, Wall } from '../types'

const NAME_A = ['Port', 'North', 'East', 'West', 'South', 'Old', 'New', 'Fort', 'Lake', 'Mount', 'Cape', 'Grand', 'Iron', 'Silver', 'Red', 'Stone']
const NAME_B = ['Ashford', 'Brook', 'Cove', 'Dale', 'Ridge', 'Haven', 'Mill', 'Point', 'Shore', 'Vale', 'Harbor', 'Heights', 'Crossing', 'Park', 'Bridge', 'Falls']

/** A tile's name, from its coordinates (the home tile is always "Central City"). */
export function tileName(seed: number, tx: number, ty: number): string {
  if (tx === 0 && ty === 0) return 'Central City'
  const h = hash3(seed ^ 0xabc, tx, ty)
  return NAME_A[h & 15] + ' ' + NAME_B[(h >>> 8) & 15]
}

const rec = (cx: number, cy: number, hx: number, hy: number): StaticRec => ({ body: null, cx, cy, hx, hy, always: false, on: false })

/**
 * One tile of the endless world: a 16 x 16 block town between four highways. Everything is a pure function of
 * (seed, tx, ty), in absolute world coordinates, so the same tile always looks the same whichever window it is seen through.
 * The home tile column always has its river at column RIVER_I; other tile columns have one about 45% of the time. A river runs through every tile of its column (so it flows on),
 * is a narrow channel with grass banks, and every street that meets it crosses on a bridge.
 */
export function generateTile(seed: number, tx: number, ty: number, V: LineSet, H: LineSet): Tile {
  const R = rng(hash3(seed ^ 0x51ed, tx, ty))
  const NV = TILE + 1,
    NH = TILE + 1
  const vx = V.pos,
    vw = V.wid,
    hy = H.pos,
    hw = H.wid
  const home = tx === 0 && ty === 0

  // ---------- districts: a seeded Voronoi over a handful of seed points ----------
  const fx = (f: number) => vx[0] + f * (vx[NV - 1] - vx[0])
  const fy = (f: number) => hy[0] + f * (hy[NH - 1] - hy[0])
  const J = (m: number) => (R() - 0.5) * m
  let seeds: DistrictSeed[]
  if (home) {
    seeds = [
      { x: fx(0.5 + J(0.06)), y: fy(0.5 + J(0.06)), district: 'downtown' }, // the spawn point is downtown
      { x: fx(0.3), y: fy(0.64), district: 'downtown' },
      { x: fx(0.82), y: fy(0.8), district: 'port' },
      { x: fx(0.18), y: fy(0.2), district: 'suburbs' },
      { x: fx(0.82), y: fy(0.2), district: 'suburbs' },
    ]
  } else {
    // every other town has its own mix: some mostly suburbs, some port-heavy, some all downtown
    const pickD = (): BlockDistrict => {
      const r = R()
      return r < 0.4 ? 'downtown' : r < 0.7 ? 'suburbs' : 'port'
    }
    seeds = [
      { x: fx(0.5 + J(0.2)), y: fy(0.5 + J(0.2)), district: pickD() },
      { x: fx(0.3 + J(0.2)), y: fy(0.64 + J(0.2)), district: pickD() },
      { x: fx(0.82 + J(0.14)), y: fy(0.8 + J(0.14)), district: pickD() },
      { x: fx(0.18 + J(0.14)), y: fy(0.2 + J(0.14)), district: pickD() },
      { x: fx(0.82 + J(0.14)), y: fy(0.2 + J(0.14)), district: pickD() },
    ]
  }
  const nearestSeed = (x: number, y: number): BlockDistrict => {
    let best = seeds[0],
      bd = 1e12
    for (const s of seeds) {
      const d = (s.x - x) * (s.x - x) + (s.y - y) * (s.y - y)
      if (d < bd) {
        bd = d
        best = s
      }
    }
    return best.district
  }
  const PARK_P: Record<BlockDistrict, number> = { downtown: 0.04, port: 0, suburbs: 0.22 }
  const PLAZA_P: Record<BlockDistrict, number> = { downtown: 0.1, port: 0.06, suburbs: 0.04 }

  // ---------- the river: it depends only on the tile COLUMN, so it runs on through the tiles above and below ----------
  let riverCol = -1
  const RV = rng(hash3(seed ^ 0x717e5, tx, 0))
  if (tx === 0) riverCol = RIVER_I
  else if (RV() < 0.45) riverCol = 3 + ((RV() * 9) | 0)
  const bridgeRows = riverCol >= 0 ? Array.from({ length: NH }, (_, j) => j) : [] // every street (and the highways) crosses it on a bridge
  // the channel itself is narrower than the block column: grass banks either side
  let chanX0 = 0,
    chanX1 = 0
  if (riverCol >= 0) {
    const left = vx[riverCol] + vw[riverCol] / 2,
      right = vx[riverCol + 1] - vw[riverCol + 1] / 2
    const w = Math.min(40, Math.max(24, (right - left) * 0.42))
    chanX0 = (left + right) / 2 - w / 2
    chanX1 = (left + right) / 2 + w / 2
  }

  // ---------- blocks ----------
  const blocks: Block[] = []
  for (let j = 0; j < NH - 1; j++) {
    for (let i = 0; i < NV - 1; i++) {
      const x0 = vx[i] + vw[i] / 2,
        x1 = vx[i + 1] - vw[i + 1] / 2,
        y0 = hy[j] + hw[j] / 2,
        y1 = hy[j + 1] - hw[j + 1] / 2
      const district = nearestSeed((x0 + x1) / 2, (y0 + y1) / 2)
      const b: Block = { i, j, x0, x1, y0, y1, type: 'build', district }
      if (i === riverCol) {
        b.type = 'water'
        blocks.push(b)
        continue
      }
      const w = x1 - x0,
        h = y1 - y0
      const r = R()
      if (w > 50 && h > 50 && r < PARK_P[district]) b.type = 'park'
      else if (w > 40 && h > 40 && r < PARK_P[district] + PLAZA_P[district]) b.type = 'plaza'
      blocks.push(b)
    }
  }

  // ---------- superblocks: sweeping bends and roundabouts in 2 x 2 block parks ----------
  // (their own random stream, like the lots, so the rest of the town doesn't depend on them)
  const supers: SuperBlock[] = []
  const curves: BlockRoad[] = []
  const sbNodes = new Set<number>() // tile-local crossings a superblock uses, as j * NV + i
  {
    const RC = rng(hash3(seed ^ 0x2c0ffee, tx, ty))
    const K = 1.657 // Hermite tangent length for a quarter ellipse, in units of the semi-axis
    const kinds: ('bend' | 'round')[] = ['bend', 'bend', 'bend', 'round', 'round']
    for (const kind of kinds) {
      for (let attempt = 0; attempt < 60; attempt++) {
        const i = 1 + ((RC() * 13) | 0),
          j = 1 + ((RC() * 13) | 0) // top-left block: keeps clear of the highway ring and its ramps
        if (i <= 8 && 8 <= i + 2 && j <= 8 && 8 <= j + 2) continue // the middle crossing is where the window starts
        if (riverCol >= 0 && i <= riverCol + 1 && i + 2 >= riverCol) continue
        const idx = [j * TILE + i, j * TILE + i + 1, (j + 1) * TILE + i, (j + 1) * TILE + i + 1]
        if (idx.some((q) => blocks[q].sb || blocks[q].type === 'water')) continue
        const nodes: number[] = []
        for (let dj = 0; dj < 3; dj++) for (let di = 0; di < 3; di++) nodes.push((j + dj) * NV + i + di)
        if (nodes.some((n) => sbNodes.has(n))) continue // superblocks never share a crossing
        const sb: SuperBlock = {
          i,
          j,
          kind,
          x0: vx[i] + vw[i] / 2,
          x1: vx[i + 2] - vw[i + 2] / 2,
          y0: hy[j] + hw[j] / 2,
          y1: hy[j + 2] - hw[j + 2] / 2,
          ci: i + 1,
          cj: j + 1,
          cx: vx[i + 1],
          cy: hy[j + 1],
          ri: 0,
          ro: 0,
          arcs: [],
        }
        if (kind === 'round') {
          sb.ro = Math.max(vw[i + 1], hw[j + 1]) / 2 + 10
          sb.ri = sb.ro - 8
        } else {
          // mid-side crossings: T top, B bottom, L left, R right. Each arc leaves its crossing along that street's own direction.
          const T = [i + 1, j],
            B = [i + 1, j + 2],
            L = [i, j + 1],
            R = [i + 2, j + 1]
          const arc = (p: number[], q: number[], angA: number, angB: number, vertFirst: boolean): void => {
            const ax = vx[p[0]],
              ay = hy[p[1]],
              bx = vx[q[0]],
              by = hy[q[1]]
            const dx = Math.abs(bx - ax),
              dy = Math.abs(by - ay)
            const r = hermite(ax, ay, bx, by, angA, angB, K * (vertFirst ? dy : dx), K * (vertFirst ? dx : dy))
            r.ai = p[0]
            r.aj = p[1]
            r.bi = q[0]
            r.bj = q[1]
            sb.arcs.push(r)
          }
          const H = Math.PI / 2
          if (RC() < 0.5) {
            arc(T, R, H, 0, true) // south out of T, east into R
            arc(L, B, 0, H, false) // east out of L, south into B
          } else {
            arc(T, L, H, Math.PI, true) // south out of T, west into L
            arc(R, B, Math.PI, H, false) // west out of R, south into B
          }
          for (const r of sb.arcs) curves.push(r)
        }
        for (const q of idx) blocks[q].sb = sb
        for (const q of idx) blocks[q].type = 'park'
        for (const n of nodes) sbNodes.add(n)
        supers.push(sb)
        break
      }
    }
  }

  // ---------- decorations: three statue squares, a few sandy lots, rocky hills in the parks ----------
  // (their own random stream, like the lots and superblocks, so the rest of the town doesn't depend on them)
  const RD = rng(hash3(seed ^ 0x5a1e5, tx, ty))
  const squares: SuperBlock[] = []
  {
    const nearRiver = (b: Block) => riverCol >= 0 && Math.abs(b.i - riverCol) <= 1
    const sized = (b: Block, lo: number, hi: number) => b.x1 - b.x0 >= lo && b.x1 - b.x0 <= hi && b.y1 - b.y0 >= lo && b.y1 - b.y0 <= hi
    // the statue squares sit ON crossings: a roundabout with a statue on its island, and a paved plaza corner in each of the four blocks around it.
    // Three per town, well apart, never beside a bend, a roundabout or the river (in the home town: the three nearest the start).
    const cand: { i: number; j: number; score: number }[] = []
    for (let j = 2; j <= TILE - 2; j++)
      for (let i = 2; i <= TILE - 2; i++) {
        if (i === 8 && j === 8) continue // the spawn crossing
        if (V.type[i] === 'alley' || H.type[j] === 'alley' || V.type[i] === 'highway' || H.type[j] === 'highway') continue
        if (riverCol >= 0 && Math.abs(i - riverCol) <= 2) continue
        let free = true
        for (let dj = -1; dj <= 1 && free; dj++) for (let di = -1; di <= 1; di++) if (sbNodes.has((j + dj) * NV + i + di)) free = false
        if (!free) continue
        const around = [blocks[(j - 1) * TILE + i - 1], blocks[(j - 1) * TILE + i], blocks[j * TILE + i - 1], blocks[j * TILE + i]]
        if (around.some((q) => q.sb || q.type === 'water')) continue
        const score = home ? (vx[i] - vx[8]) ** 2 + (hy[j] - hy[8]) ** 2 : (nearestSeed(vx[i], hy[j]) === 'downtown' ? 0 : 0.6) + RD()
        cand.push({ i, j, score })
      }
    cand.sort((p, q) => p.score - q.score)
    const picked: { i: number; j: number }[] = []
    for (const gap of [4, 3]) {
      for (const c of cand) {
        if (picked.length >= 3) break
        if (picked.every((p) => Math.max(Math.abs(p.i - c.i), Math.abs(p.j - c.j)) >= gap)) picked.push(c)
      }
    }
    const CORNER = 24
    picked.forEach(({ i, j }, k) => {
      const ro = Math.max(vw[i], hw[j]) / 2 + 10
      squares.push({ i: i - 1, j: j - 1, kind: 'square', x0: vx[i] - ro, x1: vx[i] + ro, y0: hy[j] - ro, y1: hy[j] + ro, ci: i, cj: j, cx: vx[i], cy: hy[j], ri: ro - 8, ro, arcs: [], k })
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) sbNodes.add((j + dj) * NV + i + di) // tunnels, jumps and roadworks keep clear
      // the plaza corner of each of the four blocks, and no buildings on it
      const corner = (blk: Block, right: boolean, bottom: boolean) => {
        const w = Math.min(CORNER, blk.x1 - blk.x0 - 8),
          h = Math.min(CORNER, blk.y1 - blk.y0 - 8)
        const c = { x0: right ? blk.x1 - w : blk.x0, x1: right ? blk.x1 : blk.x0 + w, y0: bottom ? blk.y1 - h : blk.y0, y1: bottom ? blk.y1 : blk.y0 + h, cx: vx[i], cy: hy[j], ro }
        blk.corner = c
        if (blk.type !== 'build') return
        const GAP = 3,
          ix0 = blk.x0 + SIDEWALK,
          iy0 = blk.y0 + SIDEWALK,
          ix1 = blk.x1 - SIDEWALK,
          iy1 = blk.y1 - SIDEWALK
        const rest: Rect[] = []
        const sx0 = right ? ix0 : c.x1 + GAP,
          sx1 = right ? c.x0 - GAP : ix1
        if (sx1 > sx0) rest.push({ x0: sx0, y0: iy0, x1: sx1, y1: iy1 })
        const sy0 = bottom ? iy0 : c.y1 + GAP,
          sy1 = bottom ? c.y0 - GAP : iy1
        if (sy1 > sy0) rest.push({ x0: c.x0, y0: sy0, x1: c.x1, y1: sy1 })
        blk.lots = []
        blk.rest = rest
      }
      corner(blocks[(j - 1) * TILE + i - 1], true, true) // north-west block: the crossing is at its bottom-right
      corner(blocks[(j - 1) * TILE + i], false, true) // north-east: bottom-left
      corner(blocks[j * TILE + i - 1], true, false) // south-west: top-right
      corner(blocks[j * TILE + i], false, false) // south-east: top-left
    })
    // sandy lots: unbuilt ground in the suburbs and the port
    const sandy = blocks.filter((b) => b.type !== 'water' && !b.corner && !b.sb && !nearRiver(b) && b.district !== 'downtown' && sized(b, 30, 160))
    const rank = new Map<Block, number>(sandy.map((b) => [b, (b.type === 'plaza' || b.type === 'park' ? 0 : 1) + RD() * 1.4]))
    sandy.sort((p, q) => rank.get(p)! - rank.get(q)!)
    const nSand = 2 + ((RD() * 3) | 0)
    for (const b of sandy.slice(0, nSand)) b.type = 'sand'
  }

  // ---------- landmark lots: photo set pieces at their real-world size ----------
  // (a separate generator, so the rest of the city doesn't depend on how many lots there are)
  // A lot is anchored in one corner of its block; the strips left over get ordinary generated buildings (block.rest).
  {
    const RL = rng(hash3(seed ^ 0x5bd1e995, tx, ty))
    const LOT_GAP = 3
    const inner = (b: Block): Rect => ({ x0: b.x0 + SIDEWALK, y0: b.y0 + SIDEWALK, x1: b.x1 - SIDEWALK, y1: b.y1 - SIDEWALK })
    /** put a w x h box in one corner of `r` and return it plus the leftover strips beside and behind it */
    const anchored = (r: Rect, w: number, h: number, right: boolean, bottom: boolean): { box: Rect; rest: Rect[] } => {
      const bx0 = right ? r.x1 - w : r.x0,
        by0 = bottom ? r.y1 - h : r.y0
      const box: Rect = { x0: bx0, y0: by0, x1: bx0 + w, y1: by0 + h }
      const rest: Rect[] = []
      const sx0 = right ? r.x0 : box.x1 + LOT_GAP,
        sx1 = right ? box.x0 - LOT_GAP : r.x1
      if (sx1 > sx0) rest.push({ x0: sx0, y0: r.y0, x1: sx1, y1: r.y1 })
      const sy0 = bottom ? r.y0 : box.y1 + LOT_GAP,
        sy1 = bottom ? box.y0 - LOT_GAP : r.y1
      if (sy1 > sy0) rest.push({ x0: box.x0, y0: sy0, x1: box.x1, y1: sy1 })
      return { box, rest }
    }
    // single landmarks: the campus in the port, residences downtown
    for (const art of [LOTS.campus, LOTS.residence]) {
      const cands: { b: Block; rot: 0 | 1; s: number; score: number }[] = []
      for (const b of blocks) {
        if (b.type !== 'build' || b.lots || b.district !== art.district) continue
        const r = inner(b)
        const f = fitScale(art, r.x1 - r.x0, r.y1 - r.y0)
        if (f) cands.push({ b, rot: f.rot, s: f.s, score: Math.abs(f.s - 1) + RL() * 0.1 })
      }
      cands.sort((p, q) => p.score - q.score)
      for (const c of cands.slice(0, art.count)) {
        const [w, h] = lotDims(art, c.s, c.rot)
        const { box, rest } = anchored(inner(c.b), w, h, RL() < 0.5, RL() < 0.5)
        c.b.lots = [{ art: art.id, ...box, rot: c.rot, flipX: RL() < 0.5, flipY: RL() < 0.5 }]
        c.b.rest = rest
      }
    }
    // villas: a street of them, as many as fit in a suburbs block
    {
      const art = LOTS.villa
      const VILLA_GAP = 2
      const cands: { b: Block; g: NonNullable<ReturnType<typeof tileGrid>>; score: number }[] = []
      for (const b of blocks) {
        if (b.type !== 'build' || b.lots || b.district !== art.district) continue
        const r = inner(b)
        const g = tileGrid(art, r.x1 - r.x0, r.y1 - r.y0, VILLA_GAP)
        if (g) cands.push({ b, g, score: g.cols * g.rows + RL() * 1.5 })
      }
      cands.sort((p, q) => q.score - p.score)
      for (const c of cands.slice(0, art.count)) {
        const { cols, rows, tw, th, rot } = c.g
        const gw = cols * tw + (cols - 1) * VILLA_GAP,
          gh = rows * th + (rows - 1) * VILLA_GAP
        const { box, rest } = anchored(inner(c.b), gw, gh, RL() < 0.5, RL() < 0.5)
        const lots: LotPlacement[] = []
        for (let rr = 0; rr < rows; rr++)
          for (let cc = 0; cc < cols; cc++) {
            const x0 = box.x0 + cc * (tw + VILLA_GAP),
              y0 = box.y0 + rr * (th + VILLA_GAP)
            lots.push({ art: art.id, x0, y0, x1: x0 + tw, y1: y0 + th, rot, flipX: RL() < 0.5, flipY: RL() < 0.5 })
          }
        c.b.lots = lots
        c.b.rest = rest
      }
    }
  }

  // ---------- buildings ----------
  const buildings: Building[] = []
  const trees: Tree[] = []

  function push(kind: BuildingKind, district: BlockDistrict, x0: number, y0: number, x1: number, y1: number, height: number, color: RGB, roofProps: boolean): void {
    const w = x1 - x0,
      h = y1 - y0
    const k = 0.85 + Math.min(height / 95, 1) * 0.35
    const props: Building['props'] = []
    if (roofProps) {
      const np = (R() * 4) | 0
      for (let q = 0; q < np; q++) {
        const pw = 2 + R() * 4,
          ph = 2 + R() * 4
        props.push({ ox: (R() - 0.5) * (w - pw - 3), oy: (R() - 0.5) * (h - ph - 3), w: pw, h: ph })
      }
    }
    buildings.push({
      kind,
      x: (x0 + x1) / 2,
      y: (y0 + y1) / 2,
      theta: 0,
      hx: w / 2,
      hy: h / 2,
      x0,
      y0,
      x1,
      y1,
      height,
      roof: `rgb(${(color[0] * k) | 0},${(color[1] * k) | 0},${(color[2] * k) | 0})`,
      wall: `rgb(${(color[0] * k * 0.55) | 0},${(color[1] * k * 0.55) | 0},${(color[2] * k * 0.55) | 0})`,
      props,
      hasHeli: kind === 'tower' && R() < 0.05 && w > 25 && h > 25,
      stamp: 0,
    })
    void district
  }

  // downtown: tall towers split into narrow slabs with alleys between some of them
  function towerSplit(x0: number, y0: number, x1: number, y1: number, depth: number): void {
    const w = x1 - x0,
      h = y1 - y0
    if (depth < 3 && Math.max(w, h) > 55 && (R() < 0.9 || Math.max(w, h) > 80)) {
      const gap = R() < 0.5 ? 8 : 0
      if (w >= h) {
        const cut = x0 + w * (0.35 + R() * 0.3)
        towerSplit(x0, y0, cut - gap / 2, y1, depth + 1)
        towerSplit(cut + gap / 2, y0, x1, y1, depth + 1)
      } else {
        const cut = y0 + h * (0.35 + R() * 0.3)
        towerSplit(x0, y0, x1, cut - gap / 2, depth + 1)
        towerSplit(x0, cut + gap / 2, x1, y1, depth + 1)
      }
      return
    }
    const m = R() < 0.4 ? 0 : R() * 2
    const bx0 = x0 + m,
      by0 = y0 + m,
      bx1 = x1 - m,
      by1 = y1 - m
    if (bx1 - bx0 < 9 || by1 - by0 < 9) return
    const height = 25 + Math.pow(R(), 1.6) * 120
    push('tower', 'downtown', bx0, by0, bx1, by1, height, PALETTES.downtown[(R() * PALETTES.downtown.length) | 0], true)
  }

  // port: container yards (stacks with aisles between them) or big low warehouses
  function genPort(x0: number, y0: number, x1: number, y1: number): void {
    const w = x1 - x0,
      h = y1 - y0
    if (R() < 0.55 && w > 60 && h > 40) {
      for (let cy = y0 + 7; cy < y1 - 14; cy += 25) {
        for (let cx = x0 + 7; cx < x1 - 26; cx += 28) {
          if (R() < 0.25) continue
          const cols = 1 + ((R() * 2) | 0),
            rows = 2 + ((R() * 2) | 0)
          for (let c = 0; c < cols; c++)
            for (let r = 0; r < rows; r++) {
              const px = cx + c * 13,
                py = cy + r * 3.1
              push('container', 'port', px, py, px + 12, py + 2.7, R() < 0.35 ? 5.4 : 2.7, CONTAINER_COLORS[(R() * CONTAINER_COLORS.length) | 0], false)
            }
        }
      }
    } else {
      const m = 2 + R() * 4
      const splitX = w > 110 && R() < 0.7
      const parts: [number, number, number, number][] = splitX
        ? [[x0 + m, y0 + m, x0 + w / 2 - 5, y1 - m], [x0 + w / 2 + 5, y0 + m, x1 - m, y1 - m]]
        : [[x0 + m, y0 + m, x1 - m, y1 - m]]
      for (const p of parts) if (p[2] - p[0] > 12 && p[3] - p[1] > 12) push('warehouse', 'port', p[0], p[1], p[2], p[3], 6 + R() * 10, PALETTES.port[(R() * PALETTES.port.length) | 0], true)
    }
  }

  // suburbs: a grid of small houses with gardens (the lot between them is lawn) and a few trees
  function genSuburbs(x0: number, y0: number, x1: number, y1: number): void {
    const w = x1 - x0,
      h = y1 - y0
    const nx = Math.max(1, Math.floor(w / 28)),
      ny = Math.max(1, Math.floor(h / 32))
    const lw = w / nx,
      lh = h / ny
    for (let iy = 0; iy < ny; iy++)
      for (let ix = 0; ix < nx; ix++) {
        const cx = x0 + (ix + 0.5) * lw + (R() - 0.5) * 3,
          cy = y0 + (iy + 0.5) * lh + (R() - 0.5) * 3
        if (R() < 0.15) continue // an empty plot
        const hw2 = 5.5 + R() * 2,
          hh2 = 6 + R() * 2
        push('house', 'suburbs', cx - hw2, cy - hh2, cx + hw2, cy + hh2, 5 + R() * 4, PALETTES.suburbs[(R() * PALETTES.suburbs.length) | 0], false)
        const nt = (R() * 3) | 0
        for (let q = 0; q < nt; q++) trees.push({ x: cx + (R() - 0.5) * lw * 0.9, y: cy + (R() - 0.5) * lh * 0.9, r: 2 + R() * 1.6, c: R() })
      }
  }

  for (const b of blocks) {
    const x0 = b.x0 + SIDEWALK,
      y0 = b.y0 + SIDEWALK,
      x1 = b.x1 - SIDEWALK,
      y1 = b.y1 - SIDEWALK
    if (b.corner) trees.push({ x: (b.corner.x0 + b.corner.x1) / 2, y: (b.corner.y0 + b.corner.y1) / 2, r: 3 + RD() * 1.2, c: RD() }) // a tree on each plaza corner
    if (b.type === 'build' && b.lots) {
      // colliders for the photos' roofs (the pictures themselves are drawn by the renderer)...
      for (const lot of b.lots) {
        const art = LOTS[lot.art]
        const kind: BuildingKind = art.id === 'villa' ? 'house' : art.id === 'campus' ? 'warehouse' : 'tower'
        for (const [u0, v0, u1, v1, height] of art.parts) {
          const [rx0, ry0, rx1, ry1] = lotRect(lot, u0, v0, u1, v1)
          push(kind, b.district, rx0, ry0, rx1, ry1, height, [90, 90, 96], false)
          const nb = buildings[buildings.length - 1]
          nb.flat = true
          nb.hasHeli = false
        }
      }
      // ...and ordinary buildings on whatever is left of the block
      for (const r of b.rest ?? []) {
        const min = b.district === 'suburbs' ? 20 : 14
        if (r.x1 - r.x0 < min || r.y1 - r.y0 < min) continue
        if (b.district === 'downtown') towerSplit(r.x0, r.y0, r.x1, r.y1, 0)
        else if (b.district === 'port') genPort(r.x0, r.y0, r.x1, r.y1)
        else genSuburbs(r.x0, r.y0, r.x1, r.y1)
      }
    } else if (b.type === 'build') {
      if (x1 - x0 < 12 || y1 - y0 < 12) {
        b.type = 'plaza'
        continue
      }
      if (b.district === 'downtown') towerSplit(x0, y0, x1, y1, 0)
      else if (b.district === 'port') genPort(x0, y0, x1, y1)
      else genSuburbs(x0, y0, x1, y1)
    } else if (b.type === 'water') {
      // the river's banks: two rows of trees along each side of the channel (where the bank is wide enough)
      for (let yy = b.y0 + 10; yy < b.y1 - 6; yy += 11) {
        for (const [side, dist] of [[-1, 6], [-1, 14], [1, 6], [1, 14]]) {
          const bank = side < 0 ? chanX0 - b.x0 : b.x1 - chanX1
          if (bank < dist + 8 || RD() < 0.35) continue
          trees.push({ x: (side < 0 ? chanX0 - dist : chanX1 + dist) + (RD() - 0.5) * 4, y: yy + (RD() - 0.5) * 5, r: 2.6 + RD() * 1.6, c: RD() })
        }
      }
    } else if (b.type === 'park' && b.sb?.kind !== 'bend') {
      const sb = b.sb
      // rocky hills: an outcrop or two in the roomier plain parks
      const rocks: Rect[] = []
      if (!sb && x1 - x0 > 60 && y1 - y0 > 60 && RD() < 0.4) {
        const n = 1 + (RD() < 0.4 ? 1 : 0)
        for (let q = 0; q < n; q++) {
          const rw = 12 + RD() * 14,
            rh = 12 + RD() * 14
          const rx = x0 + 10 + RD() * Math.max(0, x1 - x0 - 20 - rw),
            ry = y0 + 10 + RD() * Math.max(0, y1 - y0 - 20 - rh)
          const r: Rect = { x0: rx, y0: ry, x1: rx + rw, y1: ry + rh }
          if (rocks.some((o) => r.x0 < o.x1 + 4 && r.x1 > o.x0 - 4 && r.y0 < o.y1 + 4 && r.y1 > o.y0 - 4)) continue
          if (b.corner && r.x0 < b.corner.x1 + 4 && r.x1 > b.corner.x0 - 4 && r.y0 < b.corner.y1 + 4 && r.y1 > b.corner.y0 - 4) continue
          rocks.push(r)
          push('rock', b.district, r.x0, r.y0, r.x1, r.y1, 8 + RD() * 6, [112, 108, 102], false)
          buildings[buildings.length - 1].art = (RD() * 1000) | 0
        }
      }
      for (let ty = y0 + 8; ty < y1 - 4; ty += 13) {
        for (let tx = x0 + 8; tx < x1 - 4; tx += 13) {
          if (R() < 0.7) {
            const t: Tree = { x: tx + (R() - 0.5) * 8, y: ty + (R() - 0.5) * 8, r: 3 + R() * 2.5, c: R() }
            if (rocks.some((o) => t.x > o.x0 - t.r && t.x < o.x1 + t.r && t.y > o.y0 - t.r && t.y < o.y1 + t.r)) continue // none growing out of a rock
            if (b.corner && t.x > b.corner.x0 - t.r && t.x < b.corner.x1 + t.r && t.y > b.corner.y0 - t.r && t.y < b.corner.y1 + t.r) continue // nor on a plaza
            if (sb) {
              const clear = sb.ro + t.r + 3 // no canopy over a roundabout
              if ((t.x - sb.cx) * (t.x - sb.cx) + (t.y - sb.cy) * (t.y - sb.cy) < clear * clear) continue
            }
            trees.push(t)
          }
        }
      }
    }
  }
  // the statues, one on each square's island (inside the island, clear of the ring lane)
  for (const sq of squares) {
    const h = Math.min(4.5, sq.ri * 0.6)
    const dist = nearestSeed(sq.cx, sq.cy)
    push('statue', dist, sq.cx - h, sq.cy - h, sq.cx + h, sq.cy + h, 9, [140, 142, 148], false)
    const monument = buildings[buildings.length - 1]
    monument.art = sq.k
    monument.ri = sq.ri
    // the monument fills the whole island: two more boxes (colliders only, never drawn) make a cross out to its edge, their corners still inside the island
    for (const [fx, fy] of [[0.9, 0.4], [0.4, 0.9]]) {
      push('statue', dist, sq.cx - fx * sq.ri, sq.cy - fy * sq.ri, sq.cx + fx * sq.ri, sq.cy + fy * sq.ri, 9, [140, 142, 148], false)
      const box = buildings[buildings.length - 1]
      box.hidden = true
      box.art = sq.k
      box.ri = sq.ri
    }
  }
  // bend parks: trees over the whole 2 x 2 park (the inner streets are gone), clear of the roads
  for (const sb of supers) {
    if (sb.kind !== 'bend') continue
    for (let ty = sb.y0 + 8; ty < sb.y1 - 4; ty += 13) {
      for (let tx = sb.x0 + 8; tx < sb.x1 - 4; tx += 13) {
        if (R() >= 0.7) continue
        const t: Tree = { x: tx + (R() - 0.5) * 8, y: ty + (R() - 0.5) * 8, r: 3 + R() * 2.5, c: R() }
        const clear = CURVE_W / 2 + t.r + 1.5
        if (sb.arcs.every((a: BlockRoad) => roadDist2(a, t.x, t.y) > clear * clear)) trees.push(t)
      }
    }
  }


  // ---------- highway barriers: a concrete wall along this tile's side of each of its four highways, open only at the ramps ----------
  // (the neighbouring tile adds the wall on the other side of the shared highway; the strips stop at the crossing highway, so the
  // interchange at each tile corner stays open)
  const barriers: Wall[] = []
  const BT = 0.6 // half thickness
  /** split [a, b] around the given gaps and emit one barrier rect per remaining piece */
  function strip(vertical: boolean, pos: number, a: number, b: number, gaps: [number, number][]): void {
    const cuts = gaps.slice().sort((p, q) => p[0] - q[0])
    let from = a
    const emit = (s: number, e: number) => {
      if (e - s < 0.5) return
      const mid = (s + e) / 2,
        half = (e - s) / 2
      barriers.push(vertical ? { x: pos, y: mid, hx: BT, hy: half } : { x: mid, y: pos, hx: half, hy: BT })
    }
    for (const [g0, g1] of cuts) {
      emit(from, g0)
      from = g1
    }
    emit(from, b)
  }
  const yMin = hy[0] + hw[0] / 2,
    yMax = hy[NH - 1] - hw[NH - 1] / 2
  const xMin = vx[0] + vw[0] / 2,
    xMax = vx[NV - 1] - vw[NV - 1] / 2
  const gapsH = RAMPS.map((j): [number, number] => [hy[j] - hw[j] / 2 - 2, hy[j] + hw[j] / 2 + 2]) // openings for the left/right highways
  const gapsV = RAMPS.map((i): [number, number] => [vx[i] - vw[i] / 2 - 2, vx[i] + vw[i] / 2 + 2]) // openings for the top/bottom highways
  strip(true, vx[0] + vw[0] / 2 + BT, yMin, yMax, gapsH)
  strip(true, vx[NV - 1] - vw[NV - 1] / 2 - BT, yMin, yMax, gapsH)
  strip(false, hy[0] + hw[0] / 2 + BT, xMin, xMax, gapsV)
  strip(false, hy[NH - 1] - hw[NH - 1] / 2 - BT, xMin, xMax, gapsV)

  // ---------- the river (if any): a channel down the whole tile, bridged at every road ----------
  const rivers: Rect[] = []
  const bridges: Rect[] = []
  const waterWalls: Wall[] = []
  let river: Rect = { x0: 0, y0: 0, x1: 0, y1: 0 }
  if (riverCol >= 0) {
    // it runs under the highways too (so it joins the tile above and the tile below with no gap)
    const riverY0 = hy[0] - hw[0] / 2,
      riverY1 = hy[NH - 1] + hw[NH - 1] / 2
    river = { x0: chanX0, x1: chanX1, y0: riverY0, y1: riverY1 }
    rivers.push(river)
    for (const j of bridgeRows) bridges.push({ x0: chanX0 - 1, x1: chanX1 + 1, y0: hy[j] - hw[j] / 2, y1: hy[j] + hw[j] / 2 })
    let from = riverY0
    const emit = (a: number, b: number) => {
      if (b - a < 0.5) return
      waterWalls.push({ x: (chanX0 + chanX1) / 2, y: (a + b) / 2, hx: (chanX1 - chanX0) / 2, hy: (b - a) / 2 })
    }
    for (const br of bridges) {
      emit(from, br.y0)
      from = br.y1
    }
    emit(from, riverY1)
  }

  // ---------- street features: tunnels, jump ramps, construction zones ----------
  interface Edge {
    i: number
    j: number
    horiz: boolean
  }
  const edges: Edge[] = []
  for (let j = 1; j < NH - 1; j++)
    for (let i = 1; i < NV - 2; i++) if (i !== riverCol && H.type[j] !== 'alley') edges.push({ i, j, horiz: true })
  for (let i = 1; i < NV - 1; i++)
    for (let j = 1; j < NH - 2; j++) if (i !== riverCol && i !== riverCol + 1 && V.type[i] !== 'alley') edges.push({ i, j, horiz: false })
  for (let k = edges.length - 1; k > 0; k--) {
    const r = (R() * (k + 1)) | 0
    ;[edges[k], edges[r]] = [edges[r], edges[k]]
  }
  const usedNodes = new Set<number>(sbNodes) // tunnels, ramps and construction keep clear of the superblocks
  const takeEdge = (): Edge | null => {
    for (let k = 0; k < edges.length; k++) {
      const e = edges[k]
      const a = e.j * NV + e.i,
        b = e.horiz ? a + 1 : a + NV
      if (usedNodes.has(a) || usedNodes.has(b)) continue
      usedNodes.add(a)
      usedNodes.add(b)
      edges.splice(k, 1)
      return e
    }
    return null
  }
  const edgeGeo = (e: Edge) => {
    const ax = vx[e.i],
      ay = hy[e.j]
    const bx = e.horiz ? vx[e.i + 1] : ax,
      by = e.horiz ? ay : hy[e.j + 1]
    const len = Math.hypot(bx - ax, by - ay)
    return { ax, ay, ux: (bx - ax) / len, uy: (by - ay) / len, len, w: e.horiz ? hw[e.j] : vw[e.i], lane: LANE_OFFSET[e.horiz ? H.type[e.j] : V.type[e.i]] }
  }

  const tunnels: Tunnel[] = []
  for (let n = 0; n < 8; n++) {
    const e = takeEdge()
    if (!e) break
    tunnels.push(
      e.horiz
        ? { horiz: true, x0: vx[e.i] + vw[e.i] / 2, x1: vx[e.i + 1] - vw[e.i + 1] / 2, y0: hy[e.j] - hw[e.j] / 2, y1: hy[e.j] + hw[e.j] / 2 }
        : { horiz: false, x0: vx[e.i] - vw[e.i] / 2, x1: vx[e.i] + vw[e.i] / 2, y0: hy[e.j] + hw[e.j] / 2, y1: hy[e.j + 1] - hw[e.j + 1] / 2 },
    )
  }

  const jumps: Jump[] = []
  for (let n = 0; n < 6; n++) {
    const e = takeEdge()
    if (!e) break
    const g = edgeGeo(e)
    const off = g.lane
    const cx = g.ax + g.ux * g.len * 0.42 - g.uy * off,
      cy = g.ay + g.uy * g.len * 0.42 + g.ux * off
    const lat = Math.max(2.2, g.w * 0.1)
    jumps.push({ x: cx, y: cy, hx: e.horiz ? 7 : lat, hy: e.horiz ? lat : 7, dx: g.ux, dy: g.uy })
  }

  const gravel: Rect[] = []
  const propSpots: PropSpot[] = []
  const addProp = (kind: PropSpot['kind'], x: number, y: number, angle: number) => propSpots.push({ kind, x, y, angle, gone: false })
  for (let n = 0; n < 10; n++) {
    const e = takeEdge()
    if (!e) break
    const g = edgeGeo(e)
    const off = g.lane
    const zone = Math.min(42, g.len * 0.45)
    const d0 = g.len * 0.28,
      d1 = d0 + zone
    const lane = (d: number) => ({ x: g.ax + g.ux * d - g.uy * off, y: g.ay + g.uy * d + g.ux * off })
    for (let d = d0; d <= d1; d += 5) {
      const p = lane(d)
      addProp('cone', p.x + (R() - 0.5) * 0.5, p.y + (R() - 0.5) * 0.5, 0)
    }
    const perp = Math.atan2(g.ux, -g.uy) // across the lane
    for (const d of [d0 - 3, d1 + 3]) {
      const p = lane(d)
      addProp('sawhorse', p.x, p.y, perp)
    }
    const c0 = lane(d0 - 2),
      c1 = lane(d1 + 2)
    const lat = g.w * 0.12 + 1.2
    gravel.push(
      e.horiz
        ? { x0: Math.min(c0.x, c1.x), x1: Math.max(c0.x, c1.x), y0: c0.y - lat, y1: c0.y + lat }
        : { x0: c0.x - lat, x1: c0.x + lat, y0: Math.min(c0.y, c1.y), y1: Math.max(c0.y, c1.y) },
    )
  }
  // park fences: a row of light panels along one roadside edge of each park (smash through for a shortcut)
  for (const b of blocks) {
    if (b.type !== 'park' || b.sb) continue
    const side = (R() * 4) | 0
    const horizEdge = side < 2
    const from = (horizEdge ? b.x0 : b.y0) + 6,
      to = (horizEdge ? b.x1 : b.y1) - 6
    for (let t = from; t < to; t += 3.2) {
      if (R() < 0.12) continue
      const fx = horizEdge ? t : side === 2 ? b.x0 + 1.5 : b.x1 - 1.5,
        fy = horizEdge ? (side === 0 ? b.y0 + 1.5 : b.y1 - 1.5) : t
      addProp('fence', fx, fy, horizEdge ? 0 : Math.PI / 2)
    }
  }

  const statics: StaticRec[] = []
  for (const b of buildings) statics.push(rec(b.x, b.y, b.hx, b.hy))
  for (const w of barriers) statics.push(rec(w.x, w.y, w.hx, w.hy))
  for (const w of waterWalls) statics.push(rec(w.x, w.y, w.hx, w.hy))

  return {
    tx,
    ty,
    name: tileName(seed, tx, ty),
    V,
    H,
    x0: vx[0] - vw[0] / 2,
    y0: hy[0] - hw[0] / 2,
    x1: vx[NV - 1] + vw[NV - 1] / 2,
    y1: hy[NH - 1] + hw[NH - 1] / 2,
    seeds,
    blocks,
    buildings,
    trees,
    barriers,
    rivers,
    river,
    waterWalls,
    bridges,
    tunnels,
    jumps,
    gravel,
    propSpots,
    curves,
    supers,
    squares,
    riverCol,
    bridgeRows,
    statics,
    map: null,
  }
}
