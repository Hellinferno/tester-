'use client';

import React, { createContext, useContext, useEffect, useState } from 'react';
import { Provider } from './openrouter';
import { getStored, setStored } from './settings';

interface ProviderCtx {
  provider: Provider;
  setProvider: (p: Provider) => void;
  /** Bumped when the saved custom endpoints change, so open views refetch
   *  their model lists without a provider switch or remount. */
  endpointsVersion: number;
  bumpEndpoints: () => void;
}

const Ctx = createContext<ProviderCtx>({ provider: 'openrouter', setProvider: () => {}, endpointsVersion: 0, bumpEndpoints: () => {} });

export const ProviderProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [provider, setProviderState] = useState<Provider>('openrouter');
  const [endpointsVersion, setEndpointsVersion] = useState(0);
  useEffect(() => setProviderState(getStored<Provider>('or.provider', 'openrouter')), []);
  const setProvider = (p: Provider) => {
    setProviderState(p);
    setStored('or.provider', p);
  };
  const bumpEndpoints = () => setEndpointsVersion((v) => v + 1);
  return <Ctx.Provider value={{ provider, setProvider, endpointsVersion, bumpEndpoints }}>{children}</Ctx.Provider>;
};

export const useProvider = () => useContext(Ctx);
