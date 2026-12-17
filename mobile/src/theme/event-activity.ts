import { lightBrand as brand } from '@/theme/tokens';
/** Colour describes the activity category; the page and row surfaces stay neutral. */
export const eventActivityTones = {
  all: { ink: brand.premium, surface: brand.surface },
  entries: { ink: '#245C8D', surface: '#EAF2FB' },
  matches: { ink: '#8A570C', surface: '#FFF3DC' },
  updates: { ink: '#68448A', surface: '#F2ECF8' },
} as const;
