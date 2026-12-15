"use client";
import { createContext, useContext } from "react";
import type { Yo } from "@/lib/api";

export const ContextoYo = createContext<Yo | undefined>(undefined);
export const useYo = () => useContext(ContextoYo)!;
