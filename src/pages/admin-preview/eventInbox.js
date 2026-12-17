import { createContext, useContext } from 'react';

export const EventInboxContext = createContext({});
export const useEventInbox = () => useContext(EventInboxContext);
