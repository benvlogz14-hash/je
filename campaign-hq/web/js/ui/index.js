// The Campaign HQ UI kit. Pages import everything from here: import { Page, Card, Button, toast } from '/js/ui/index.js'.
// The contract (names and props) is docs/UI-KIT.md.

export { Icon, Kbd, Dot, Spinner, Skeleton, VisuallyHidden, Portal, cx, TONES, toneColor, usePhone, useMedia } from './base.js';
export { Page, Section, Grid, Stack, Divider, Spacer } from './layout.js';
export { Card, Stat, Banner, Callout, EmptyState, Tile } from './surfaces.js';
export {
  Button, IconButton, Segmented, Tabs, Toggle, Checkbox, Radio, Field, Input, Textarea, Select, MoneyInput, DateInput, TimeInput,
  SearchInput, Slider, TonePicker, Chip, DateRange, rangeFor, Menu, Popover, FileDrop, CopyButton, Stepper,
} from './controls.js';
export { List, ListRow, Table, LoadMore, Badge, Tag, Avatar, AvatarStack, Progress, ProgressRing, GoalBar, KeyValue, Timeline } from './data.js';
export { Sheet, Drawer, Tooltip, toast, confirm, prompt, Toaster } from './overlays.js';
export { PhoneFrame, ChatBubble } from './messaging.js';
export { AppShell, BeingBuilt, SampleDataPill, setShellBell, setShellSearch, setShellCounts, setShellChat, isGray, setGray, THEMES, themeOf, setTheme, inSimple } from './shell.js';
