import { createContext, useContext } from 'react';
import { lightBrand } from '@/theme/tokens';

export const profileColors = {
  ...lightBrand,
  soft: lightBrand.glass,
  selection: `${lightBrand.messagingAction}45`,
};

export const FieldColors = createContext<typeof profileColors>(profileColors);
export const useFieldColors = () => useContext(FieldColors);
