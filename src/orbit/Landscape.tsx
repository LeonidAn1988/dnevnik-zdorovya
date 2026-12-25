import { memo, useId, type CSSProperties } from 'react'

const stops = [
  // Hour, upper sky, middle sky, horizon, glow, ridge, foothills, lake, ice
  [7, '201f49', '61538d', 'ec9291', 'ffac81', '896992', '544879', 'b57a91', 'efb4b1'],
  [8, '282954', '7765a1', 'ffb89a', 'ffce98', '9277a1', '534b80', 'd695a3', 'ffe4cb'],
  [12.5, '114674', '439ec9', 'c3f1fa', 'fff9d8', '669ac4', '305985', '6cc6d9', 'f0ffff'],
  [15, '1b467b', '589abd', 'fae9c3', 'ffe0a2', '858fb5', '474d7c', '94bbce', 'ffe3c3'],
  [17.5, '462457', 'ba466c', 'ff864d', 'ffab4b', 'bd4d65', '642d57', 'ee6448', 'ffbd7a'],
  [19, '262253', '514086', 'b46897', 'ffa06b', '685385', '393463', '7e6799', 'c398bc'],
  [20.5, '111539', '222e62', '516898', 'aad9ff', '344579', '232954', '44679e', '829dd0'],
  [22, '0d1130', '192657', '455881', 'aadeff', '31416d', '1f2852', '4773aa', '7999cf'],
] as const
const fullDay = [
  [5, '111539', '222e62', '516898', 'aad9ff', '344579', '232954', '44679e', '829dd0'],
  [6, '191938', '48416e', 'bf7891', 'ffac89', '795a8b', '4a406b', '936491', 'cba5c8'],
  ...stops,
] as const
const clamp = (x: number) => Math.min(1, Math.max(0, x))
function blend(from: string, to: string, t: number) {
  const part = (at: number) => {
    const a = parseInt(from.slice(at, at + 2), 16)
    const b = parseInt(to.slice(at, at + 2), 16)
    return Math.round(a + (b - a) * t)
  }
  return 'rgb(' + part(0) + ',' + part(2) + ',' + part(4) + ')'
}
export function skyAt(hour: number, overnight = false) {
  // От полуночи до рассвета возвращается ночная палитра. Светила же
  // продолжают идти по местному времени, иначе ночью восходило солнце.
  const paletteHour = overnight && hour < 5 ? 22 - hour * 0.3 : hour
  const colours = overnight ? fullDay : stops
  const i = Math.max(
    1,
    colours.findIndex(([h]) => h >= Math.min(22, paletteHour))
  )
  const a = colours[i - 1],
    b = colours[i]
  const t = clamp((paletteHour - a[0]) / (b[0] - a[0]))
  const palette = a.slice(1).map((hex, k) => blend(String(hex), String(b[k + 1]), t))
  const [high, mid, low, glow, ridge, hills, water, ice] = palette
  const night = overnight && hour < 7 ? clamp((7 - hour) / 2) : clamp((hour - 18.5) / 2)
  const day = clamp((hour - 8) / 3) * clamp((17 - hour) / 2)
  const stars = night + (1 - night) * 0.58 * clamp((10 - hour) / 2.8)
  const phase =
    overnight && hour < 6 ? 'night' : hour < 9 ? 'dawn' : hour < 16 ? 'day' : hour < 19.5 ? 'sunset' : 'night'
  return {
    phase,
    hour,
    night,
    day,
    stars,
    glow,
    ridge,
    hills,
    water,
    ice,
    style: { '--high': high, '--mid': mid, '--low': low } as CSSProperties,
  }
}

const Stars = memo(function Stars() {
  return (
    <>
      {Array.from({ length: 94 }, (_, i) => (
        <i
          key={i}
          style={{
            top: ((i * 97) % 83) + '%',
            left: ((i * 31.7) % 100) + '%',
            opacity: 0.23 + (i % 4) * 0.21,
          }}
        />
      ))}
    </>
  )
})
const Trees = memo(function Trees({ panorama }: { panorama: boolean }) {
  return (
    <g fill={panorama ? 'var(--paper)' : '#10132b'}>
      <path
        d={
          'M0 113Q45 141 82 150L133 164L182 173L251 174L317 164Q375 148 430 112' +
          (panorama ? 'L535 86V196H-105V85Z' : 'V196H0Z')
        }
      />
      {Array.from({ length: panorama ? 78 : 34 }, (_, i) => {
        const x = i < 34 ? (i % 17) * 5 : -5 * (1 + ((i - 34) % 22))
        const left = i < 17 || (i >= 34 && i < 56)
        const y = x < 0 ? 116 + x * 0.26 : 124 + x * 0.45
        const scale = ((18 + ((i * 137) % 43)) * (x < 0 ? 0.8 : 1 - x / 101)) / 60
        return (
          <path
            key={i}
            transform={'translate(' + (left ? x : 430 - x) + ' ' + y + ') scale(' + scale + ')'}
            d="M0-60l-6 21 3-2-7 17 5-3-9 17 7-3-8 13h30L7-13l7 3-9-17 5 3-7-17 3 2Z"
          />
        )
      })}
    </g>
  )
})

export function lightAt(hour: number, night: number) {
  const sunX = 213 + (hour - 12.5) * 16
  const sunY = 57 + 2.03 * (hour - 12.5) ** 2
  const midnight = hour < 12 ? hour : hour - 24
  const moonX = 216 - midnight * 18
  const moonY = 45 + 1.8 * (midnight - 0.65) ** 2
  const sun = clamp(19.25 - hour) * (hour < 7 ? 1 - night : 1)
  const reflection = sunX * (1 - night) + moonX * night
  return { sunX, sunY, moonX, moonY, sun, reflection }
}

export function Landscape({ sky, panorama = false }: { sky: ReturnType<typeof skyAt>; panorama?: boolean }) {
  const prefix = useId()
  const { hour, night, day, stars, glow, ridge, hills, water, ice } = sky
  const { sunX, sunY, moonX, moonY, sun, reflection } = lightAt(hour, night)
  // Continuous paths keep the mountain gradients seamless on wider screens.
  const extend = (sides: string) => (panorama ? sides : '')
  return (
    <>
      <div className="stars" aria-hidden="true" style={{ opacity: stars }}>
        <Stars />
      </div>
      <svg
        viewBox={panorama ? '-105 0 640 196' : '0 0 430 196'}
        className="horizon"
        aria-hidden="true"
        preserveAspectRatio="xMidYMax slice"
      >
        <defs>
          <radialGradient id={prefix + 'halo'}>
            <stop stopColor={glow} stopOpacity=".96" />
            <stop offset=".34" stopColor={glow} stopOpacity=".39" />
            <stop offset="1" stopColor={glow} stopOpacity="0" />
          </radialGradient>
          <linearGradient id={prefix + 'peaks'} x2="0" y2="1">
            <stop stopColor={ice} />
            <stop offset=".46" stopColor={ridge} />
            <stop offset="1" stopColor={hills} />
          </linearGradient>
          <linearGradient id={prefix + 'lake'} x2="0" y2="1">
            <stop stopColor={water} />
            <stop offset="1" stopColor={hills} />
          </linearGradient>
          <linearGradient id={prefix + 'shore'} x2="0" y2="1">
            <stop stopColor={hills} />
            <stop offset="1" stopColor="#111633" />
          </linearGradient>
          <radialGradient id={prefix + 'wake'}>
            <stop stopColor={glow} />
            <stop offset="1" stopColor={glow} stopOpacity="0" />
          </radialGradient>
        </defs>

        <g transform={'translate(' + sunX + ' ' + sunY + ')'} opacity={sun}>
          <circle r="116" fill={'url(#' + prefix + 'halo)'} />
          <circle r="28" fill="#fff3c0" opacity=".17" />
          <circle r="20" fill="#fff5c3" opacity=".18" />
          <circle r="16" fill="#fff9cd" />
        </g>
        <g transform={'translate(' + moonX + ' ' + moonY + ')'} opacity={night}>
          <circle r="73" fill={'url(#' + prefix + 'halo)'} opacity=".49" />
          <path d="M8-16a18 18 0 1 0 8 24A17 17 0 0 1 8-16" fill="#fffadd" />
          <path d="M17-14l1.2 4.7L23-8l-4.8 1.3L17-2l-1.2-4.7L11-8l4.8-1.3Z" fill="#ffefc2" />
        </g>

        <g
          fill={ice}
          opacity={0.21 + 0.43 * day - 0.16 * night}
          transform={'translate(' + Math.sin((hour - 12) * Math.PI / 12) * 22 + ' 0)'}
        >
          <path
            d={
              'M-50 47H155L127 44Q122 38 111 39Q108 32 94 32Q84 16 65 21Q54 22 48 30Q33 28 26 37L-50 40' +
              extend('L-165 45V47') +
              'Z'
            }
          />
          <path
            d={'M274 66H490' + extend('H600V27L490 31') + 'V31L438 27Q412 13 387 40Q363 36 353 49Q328 46 319 60Z'}
          />
          <path d="M94 61L168 60L189 64H112ZM230 84L302 80L330 84Z" />
        </g>
        <g
          transform={'translate(' + (220 - (hour - 8) * 11) + ' ' + (80 - day * 28) + ')'}
          opacity={1 - night}
          stroke="#2b2c52"
          strokeWidth="1.7"
          fill="none"
          strokeLinecap="round"
        >
          <path d="M0 0q5 0 8 4 3-6 9-7M21-9q4 0 6 3 2-4 6-5M31 6q3 0 5 3 2-4 6-4" />
        </g>

        <path
          d={
            'M0 59L38 78L68 62L102 91L119 87L141 108L163 113L180 107L213 121L247 101L254 104L268 96L298 104L319 83L333 86L367 50L391 68L430 49' +
            extend('L448 34L465 49L483 44L515 62L535 46') +
            'V136H0' +
            extend('H-105V50L-85 58L-52 23L-41 38L-34 40L-10 65') +
            'Z'
          }
          fill={'url(#' + prefix + 'peaks)'}
        />
        {panorama && (
          <path
            d="M-75 48L-52 23L-41 38L-34 40L-26 49L-43 43L-50 37L-54 42L-56 38ZM430 49L448 34L465 49L450 44L447 46L442 43Z"
            fill={ice}
          />
        )}
        <path
          d="M31 83L68 62L92 83L76 76L74 79L66 72L55 79L58 74ZM304 100L319 83L333 86L367 50L392 69L378 65L369 61L374 72L360 64L355 74L348 77L339 94L320 90Z"
          fill={ice}
          opacity=".92"
        />
        <path
          d="M68 62L73 84L86 92L103 122H40L48 88ZM367 50L361 73L346 96L356 95L334 113L391 109L407 80Z"
          fill={hills}
          opacity=".34"
        />
        <path
          d={
            'M0 66L19 72L40 94L74 99L99 115L143 115L197 135H0' +
            extend('H-105V58L-73 72L-23 59') +
            'ZM430 78L401 70L359 108L328 110L318 118L288 117L236 136H430' +
            extend('H535V54L506 81L463 70') +
            'Z'
          }
          fill={hills}
        />
        <path
          d={
            'M0 91L62 116L102 122L132 135H0' +
            extend('H-105V68') +
            'ZM430 99L392 104L361 120L335 122L307 135H430' +
            extend('H535V74') +
            'Z'
          }
          fill={'url(#' + prefix + 'shore)'}
        />

        <path fill={'url(#' + prefix + 'lake)'} d="M0 133H430V180H0Z" />
        <path
          d="M60 134H350M123 138H218M231 138H359M85 143H185M263 148H367M128 153H229M230 160H292"
          opacity=".5"
          stroke={ice}
        />
        <g transform={'translate(' + reflection + ' 134)'} opacity={0.45 + sun * 0.55}>
          <ellipse rx="65" ry="29" fill={'url(#' + prefix + 'wake)'} cy="2" opacity=".56" />
          <path
            d="M-35 1H29M-22 4H8M13 4H21M-16 7H29M-27 10H15M-14 14H23M-7 18H9M16 18H20M-16 22H4M0 26H13M-10 30H2"
            stroke={blend('fff3cf', 'e4faff', night)}
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </g>
        <path
          d={
            'M0 106L65 125L92 128L138 145L79 149L181 165L224 179H0' +
            extend('H-105V90') +
            'ZM430 100L395 117L359 130L311 138L277 150L347 146L236 178H430' +
            extend('H535V88') +
            'Z'
          }
          fill="#1a2143"
        />
        <g transform="translate(90 117)">
          <path d="M-13 18V7L0-4L13 7H27V20Z" fill="#20213e" />
          <path d="M12 7H28V19H12Z" fill="#39304c" />
          <path d="M-17 8L0-7H20L31 8H12L0-3L-13 8Z" fill="#151a38" />
          <path d="M0-7H20L31 8H12Z" fill={hills} />
          <path d="M16-8H20V0H16Z" fill="#161c39" />
          <path d="M-5 5H1V11H-5ZM16 10H20V15H16ZM22 10H26V15H22Z" fill="#ffe59e" opacity={0.1 + night * 0.9} />
          <circle r="22" cx="4" cy="11" fill={'url(#' + prefix + 'wake)'} opacity={0.28 * night} />
        </g>
        <Trees panorama={panorama} />
      </svg>
    </>
  )
}
