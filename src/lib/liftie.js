const STATUSES = ['open', 'hold', 'scheduled', 'closed']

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
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      Accept: 'text/html',
    },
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

const FETCHERS = {
  'crystal-mountain': () => fetchMtnPowder(80),
  'mtbachelor': fetchMtBachelor,
  'stevens': () => fetchVailTerrainFeed(
    'https://www.stevenspass.com/the-mountain/mountain-conditions/lift-and-terrain-status.aspx'
  ),
  'whistler-blackcomb': () => fetchVailTerrainFeed(
    'https://www.whistlerblackcomb.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx'
  ),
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
