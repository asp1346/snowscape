const STATUSES = ['open', 'hold', 'scheduled', 'closed']
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

// Ski season: November through April
function isSkiSeason() {
  const month = new Date().getMonth() + 1 // 1–12
  return month >= 11 || month <= 4
}

function normalizeStats(lifts) {
  const counts = { open: 0, hold: 0, scheduled: 0, closed: 0 }
  const normalized = lifts.map(({ name, status }) => {
    const s = STATUSES.includes(status) ? status : 'closed'
    counts[s] = (counts[s] || 0) + 1
    return { name, status: s }
  })
  return {
    open: counts.open,
    total: lifts.length,
    breakdown: STATUSES.map(s => ({ status: s, count: counts[s] || 0 })),
    lifts: normalized,
  }
}

// Map Vail/FR.TerrainStatusFeed numeric or string Status to normalized status.
// Observed: Stevens Pass uses 1=Open, 0=Closed; Whistler uses 3=Open.
function normalizeVailStatus(status) {
  if (typeof status === 'string') {
    const s = status.toLowerCase()
    if (s === 'open') return 'open'
    if (s === 'onhold') return 'hold'
    if (s === 'scheduled') return 'scheduled'
    return 'closed'
  }
  if (status === 1) return 'open'
  if (status === 2) return 'hold'
  if (status === 3) return 'open'
  return 'closed'
}

async function fetchMtnPowder(feedId) {
  const res = await fetch(`https://mtnpowder.com/feed/${feedId}/lifts`, {
    headers: { Accept: 'application/json' },
    next: { revalidate: 300 },
  })
  if (!res.ok) return null
  const data = await res.json()
  return normalizeStats(
    data.map(lift => ({
      name: lift.Name,
      status: lift.StatusEnglish?.toLowerCase() || 'closed',
    }))
  )
}

async function fetchMtBachelor() {
  const res = await fetch('https://api.mtbachelor.com/api/v1/dor/drupal/lifts', {
    headers: { Accept: 'application/json' },
    next: { revalidate: 300 },
  })
  if (!res.ok) return null
  const data = await res.json()
  return normalizeStats(
    data.map(lift => ({
      name: lift.name,
      status: lift.status?.toLowerCase() || 'closed',
    }))
  )
}

// Scrapes FR.TerrainStatusFeed JSON embedded in Vail resort conditions pages.
// Used for Stevens Pass and Whistler Blackcomb.
async function fetchVailTerrainFeed(pageUrl) {
  const res = await fetch(pageUrl, {
    headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
    next: { revalidate: 300 },
  })
  if (!res.ok) return null
  const html = await res.text()

  const match = html.match(/FR\.TerrainStatusFeed = (\{.+?\});?\s*\n/s)
  if (!match) return null

  let data
  try {
    data = JSON.parse(match[1])
  } catch {
    return null
  }

  if (!data.IsSuccessful || !Array.isArray(data.Lifts)) return null

  return normalizeStats(
    data.Lifts.map(lift => ({
      name: lift.Name,
      status: normalizeVailStatus(lift.Status),
    }))
  )
}

// Scrapes Timberline Lodge conditions page — lifts are in an HTML table
// with status text "Scheduled to Operate", "Weather Permitting", "Closed for the Day", etc.
// The page has "Terrain Parks" in the tab nav before the lifts table, so we look for the
// second occurrence to find the actual section boundary.
async function fetchTimberline() {
  const res = await fetch('https://www.timberlinelodge.com/conditions/', {
    headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
    next: { revalidate: 300 },
  })
  if (!res.ok) return null
  const html = await res.text()

  const opsIdx = html.indexOf('Operations')
  if (opsIdx === -1) return null
  const opsSection = html.slice(opsIdx, opsIdx + 15000)

  // Skip the nav-tabs "Terrain Parks" link and find the first <table> after it
  const firstTerrain = opsSection.indexOf('Terrain Parks')
  const secondTerrain = opsSection.indexOf('Terrain Parks', firstTerrain + 1)
  const tableStart = opsSection.indexOf('<table', firstTerrain)
  if (tableStart === -1) return null
  const liftSection = opsSection.slice(tableStart, secondTerrain > -1 ? secondTerrain : tableStart + 5000)

  const rows = [...liftSection.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)]
  const lifts = []
  for (const [, rowHtml] of rows) {
    const cells = [...rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)]
      .map(([, c]) => c.replace(/<[^>]+>/g, ' ').trim().replace(/&#039;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' '))
    if (cells.length < 2) continue
    const [name, statusRaw] = cells
    const sl = statusRaw.toLowerCase()
    let status
    if (sl.includes('scheduled') || sl.includes('operate')) status = 'scheduled'
    else if (sl.includes('weather') || sl.includes('permitting')) status = 'hold'
    else if (sl.includes('closed') || sl.includes('snow')) status = 'closed'
    else continue
    lifts.push({ name: name.trim(), status })
  }
  return lifts.length ? normalizeStats(lifts) : null
}

// Scrapes Mt. Baker snow report page — lifts use a WordPress plugin HTML table
// with chair numbers and status-open/status-closed CSS classes.
async function fetchMtBaker() {
  const res = await fetch('https://www.mtbaker.us/snow-report/', {
    headers: {
      'User-Agent': BROWSER_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    next: { revalidate: 300 },
  })
  if (!res.ok) return null
  const html = await res.text()

  const rows = [...html.matchAll(/<tr[^>]*>(?:(?!<\/tr>).)*?chair-num(?:(?!<\/tr>).)*?<\/tr>/gs)]
  const lifts = rows.map(([row]) => {
    const numMatch = row.match(/<span class="chair-num">(\d+)<\/span>/)
    const statusMatch = row.match(/status-(open|closed|hold|scheduled)/)
    return {
      name: numMatch ? `Chair ${numMatch[1]}` : null,
      status: statusMatch ? statusMatch[1] : 'closed',
    }
  }).filter(l => l.name)

  return lifts.length ? normalizeStats(lifts) : null
}

const FETCHERS = {
  'crystal-mountain': () => fetchMtnPowder(80),
  'mtbachelor': fetchMtBachelor,
  'stevens': () => fetchVailTerrainFeed(
    'https://www.stevenspass.com/the-mountain/mountain-conditions/lift-and-terrain-status.aspx'
  ),
  'whistler-blackcomb': () => fetchVailTerrainFeed(
    'https://www.whistlerblackcomb.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx'
  ),
  'timberline-lodge': fetchTimberline,
  'mtbaker': fetchMtBaker,
}

export async function getLiftStatus(slug) {
  if (!slug) return null
  if (!isSkiSeason()) return { offSeason: true }

  const fetcher = FETCHERS[slug]
  if (!fetcher) return null

  try {
    return await fetcher()
  } catch (err) {
    console.error('Failed to fetch lift status:', slug, err)
    return null
  }
}

export function liftStatusColor(status) {
  switch (status) {
    case 'open': return 'bg-good-dot'
    case 'hold': return 'bg-low-dot'
    case 'scheduled': return 'bg-mid-dot'
    default: return 'bg-flat-dot'
  }
}

export function liftStatusLabel(status) {
  return status.charAt(0).toUpperCase() + status.slice(1)
}
