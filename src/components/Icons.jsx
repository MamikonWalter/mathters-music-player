function Svg({ size = 20, filled = false, children, ...rest }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke={filled ? 'none' : 'currentColor'}
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  )
}

export const BrandIcon = ({ size = 24, ...rest }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
    <path
      d="M4.6 18.6V6.3c0-.9 1.1-1.4 1.8-.8L12 10.2l5.6-4.7c.7-.6 1.8-.1 1.8.8v12.3"
      stroke="currentColor"
      strokeWidth="2.35"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path d="M10.3 13.9 14.2 16.2 10.3 18.5Z" fill="currentColor" />
  </svg>
)

export const SearchIcon = (props) => (
  <Svg {...props}>
    <circle cx="11" cy="11" r="6.8" />
    <path d="m20 20-3.6-3.6" />
  </Svg>
)

export const HeartIcon = ({ filled = false, ...props }) => (
  <Svg {...props} filled={filled}>
    <path d="M12 20.4s-7.4-4.5-7.4-9.3A4.1 4.1 0 0 1 12 8a4.1 4.1 0 0 1 7.4 3.1c0 4.8-7.4 9.3-7.4 9.3Z" />
  </Svg>
)

export const PlayIcon = (props) => (
  <Svg {...props} filled>
    <path d="M8 5.3v13.4L19 12 8 5.3Z" />
  </Svg>
)

export const PauseIcon = (props) => (
  <Svg {...props} filled>
    <rect x="7" y="5" width="3.6" height="14" rx="1.2" />
    <rect x="13.4" y="5" width="3.6" height="14" rx="1.2" />
  </Svg>
)

export const NextIcon = (props) => (
  <Svg {...props} filled>
    <path d="M6 6v12l9-6-9-6Z" />
    <rect x="16.8" y="6" width="2.2" height="12" rx="1.1" />
  </Svg>
)

export const PrevIcon = (props) => (
  <Svg {...props} filled>
    <path d="M18 6v12l-9-6 9-6Z" />
    <rect x="5" y="6" width="2.2" height="12" rx="1.1" />
  </Svg>
)

export const VolumeIcon = (props) => (
  <Svg {...props}>
    <path d="M4 10v4h3l4 3.2V6.8L7 10H4Z" />
    <path d="M14.8 9.6a3.4 3.4 0 0 1 0 4.8" />
    <path d="M17.4 7a7 7 0 0 1 0 10" />
  </Svg>
)

export const ShuffleIcon = ({ size = 17, ...props }) => (
  <Svg size={size} {...props}>
    <path d="M16 3h5v5" />
    <path d="M4 20 21 3" />
    <path d="M21 16v5h-5" />
    <path d="m15 15 6 6" />
    <path d="m4 4 5 5" />
  </Svg>
)

export const QueueIcon = ({ size = 18, ...props }) => (
  <Svg size={size} {...props}>
    <path d="M4 7h10" />
    <path d="M4 12h7" />
    <path d="M4 17h7" />
    <path d="M17 11.5v5" />
    <path d="M14.5 14h5" />
  </Svg>
)

export const LoopIcon = ({ size = 17, ...props }) => (
  <Svg size={size} {...props}>
    <path d="M17 2.5 20.5 6 17 9.5" />
    <path d="M3.5 11.5V10a4 4 0 0 1 4-4h13" />
    <path d="M7 21.5 3.5 18 7 14.5" />
    <path d="M20.5 12.5V14a4 4 0 0 1-4 4h-13" />
  </Svg>
)

export const HomeIcon = (props) => (
  <Svg {...props}>
    <path d="M4 10.2 12 4l8 6.2V19a1.3 1.3 0 0 1-1.3 1.3h-4.2v-5.6H9.5v5.6H5.3A1.3 1.3 0 0 1 4 19v-8.8Z" />
  </Svg>
)

export const KeyIcon = (props) => (
  <Svg {...props}>
    <circle cx="8" cy="12" r="4" />
    <path d="M12 12h9" />
    <path d="M17.5 12v3.5" />
    <path d="M20.5 12v2.5" />
  </Svg>
)

export const SettingsIcon = (props) => (
  <Svg {...props}>
    <path d="M4 7h8" />
    <path d="M16 7h4" />
    <circle cx="14" cy="7" r="2" />
    <path d="M4 17h4" />
    <path d="M12 17h8" />
    <circle cx="10" cy="17" r="2" />
  </Svg>
)

export const ImportIcon = (props) => (
  <Svg {...props}>
    <path d="M12 4v10" />
    <path d="m8 10 4 4 4-4" />
    <path d="M5 17.5v1.2c0 .7.6 1.3 1.3 1.3h11.4c.7 0 1.3-.6 1.3-1.3v-1.2" />
  </Svg>
)
