/** Set inside the phone drawer: a rail link calls it with its destination, so the drawer closes on that page. */

"use client";

import { createContext } from "react";

export const RailNavigate = createContext<((destination: string) => void) | undefined>(undefined);
