import Link from 'next/link'

export const metadata = {
  alternates: { canonical: '/guides' },
  title: 'GPS Guides & Tips | GPS Lane',
  description: 'Free GPS guides — how to choose a GPS for truck driving, GPS vs smartphone navigation, and how to pick the right CarPlay GPS screen for your vehicle.',
  keywords: 'GPS guides, GPS tips, truck GPS guide, GPS vs smartphone, CarPlay GPS screen guide',
}

const GUIDES = [
  {
    href: '/guides/gps-adapter-for-car',
    title: 'GPS Adapter for Car',
    desc: 'Choose the right 12V power adapter, charging cable, USB connector, or traffic antenna cable — without damaging compatibility.',
  },
  {
    href: '/guides/sat-nav-with-lane-guidance',
    title: 'Sat Nav With Lane Guidance',
    desc: 'What lane assist, junction view and moving lane guidance really do — plus the models, map regions and limits that matter before buying.',
  },
  {
    href: '/guides/update-tomtom-maps-without-computer',
    title: 'Update TomTom Maps Without a Computer',
    desc: 'The exact Wi-Fi update process, compatible TomTom models, hotspot limits, storage fixes, and when a computer is still part of recovery.',
  },
  {
    href: '/guides/garmin-map-update-failed',
    title: 'Garmin Map Update Failed?',
    desc: 'Recover stuck Wi-Fi and Garmin Express updates, fix copying-files errors, clear bad downloads, and solve storage failures.',
  },
  {
    href: '/guides/tomtom-map-update-failed',
    title: 'TomTom Map Update Failed?',
    desc: 'Recover stuck Wi-Fi and MyDrive Connect updates, clear broken downloads correctly, fix missing maps, and solve storage limits.',
  },
  {
    href: '/guides/garmin-drivesmart-65-map-update',
    title: 'Garmin DriveSmart 65 Map Update',
    desc: 'Model-specific Wi-Fi and Garmin Express steps, mini-USB rules, the 32 GB microSD ceiling, network fixes, and honest limits.',
  },
  {
    href: '/guides/garmin-drivesmart-66-map-update',
    title: 'Garmin DriveSmart 66 Map Update',
    desc: 'Model-specific Wi-Fi and Garmin Express steps, microSD rules, network requirements, missing-map fixes, and honest limits.',
  },
  {
    href: '/guides/garmin-drive-52-map-update',
    title: 'Garmin Drive 52 Map Update',
    desc: 'Model-specific Garmin Express steps, mini-USB cable rules, microSD storage limits, slow-download fixes, and what discontinued really means.',
  },
  {
    href: '/guides/offline-gps-navigation',
    title: 'Offline GPS Navigation',
    desc: 'What works without cell service, what quietly stops, phone offline maps vs dedicated GPS, and the setup to test before a remote road trip.',
  },
  {
    href: '/guides/garmin-nuvi-map-update',
    title: 'Garmin Nuvi Map Update',
    desc: 'What still works in 2026 — exact-model support, Garmin Express, memory-card rules, lifetime-map fine print, and when an old Nuvi is finished.',
  },
  {
    href: '/guides/garmin-express-not-recognizing-device',
    title: 'Garmin Express Not Recognizing Device?',
    desc: 'Fix USB cable, powered-mount, transfer-mode, Windows, and Mac permission problems in the right order — without factory-resetting too early.',
  },
  {
    href: '/guides/update-garmin-maps-without-computer',
    title: 'Update Garmin Maps Without a Computer',
    desc: 'The exact Wi-Fi update process, compatible Garmin models, storage fixes, and when Garmin Express is still the right tool.',
  },
  {
    href: '/guides/best-gps-for-rv-travel',
    title: 'Best GPS for RV Travel',
    desc: 'Why car navigation endangers a motorhome — the routing features that prevent bridge strikes, weight-limit traps, and propane-restricted tunnels.',
  },
  {
    href: '/guides/garmin-vs-tomtom',
    title: 'Garmin vs TomTom: An Honest Comparison',
    desc: 'The two brands that matter in dedicated GPS — interface philosophy, traffic, updates, and which one fits the way you drive.',
  },

  {
    href: '/guides/best-gps-for-truck-drivers',
    title: 'Best GPS Features for Truck Drivers',
    desc: 'What actually matters in a truck GPS — screen size, truck-specific routing, lane guidance and mount compatibility.',
  },
  {
    href: '/guides/gps-vs-smartphone-navigation',
    title: 'GPS Device vs Smartphone Navigation',
    desc: 'An honest comparison — when a dedicated GPS beats your phone, and when your phone is enough.',
  },
  {
    href: '/guides/how-to-choose-carplay-gps-screen',
    title: 'How to Choose a CarPlay GPS Screen',
    desc: 'Screen size, standalone GPS vs projection-only, installation type and what to check before buying.',
  },
  {
    href: '/guides/how-to-update-garmin-maps',
    title: 'How to Update Garmin Maps',
    desc: 'Garmin Express, Wi-Fi updates, Drive app — plus fixes for every common update error.',
  },
  {
    href: '/guides/how-to-update-tomtom-maps',
    title: 'How to Update TomTom Maps',
    desc: 'MyDrive Connect, Wi-Fi updates, lifetime map coverage — plus fixes for every common error.',
  },
  {
    href: '/guides/gps-map-update-not-working',
    title: 'GPS Map Update Not Working?',
    desc: '15 proven fixes for every common update failure — Garmin, TomTom, and standalone units.',
  },
]

export default function GuidesPage() {
  return (
    <div className="container" style={{ padding: '0.5rem 1.25rem 2.5rem' }}>
      <div className="page-head">
        <h1>GPS Guides &amp; Tips</h1>
        <p className="lede">Free, practical guides to help you choose, install and get the most from your GPS navigation.</p>
      </div>
      <div className="grid grid-3">
        {GUIDES.map((g) => (
          <Link key={g.href} href={g.href} className="card" style={{ padding: '1.6rem', textDecoration: 'none' }}>
            <h3 style={{ color: 'var(--text)' }}>{g.title}</h3>
            <p className="muted" style={{ fontSize: '0.92rem', marginBottom: '0.75rem' }}>{g.desc}</p>
            <span style={{ color: 'var(--primary)', fontWeight: 600, fontSize: '0.9rem' }}>Read guide →</span>
          </Link>
        ))}
      </div>
    </div>
  )
}
