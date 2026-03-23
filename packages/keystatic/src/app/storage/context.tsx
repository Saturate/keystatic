import { createContext, useContext } from 'react';
import type { ClientStorageProvider } from './provider';

const StorageProviderContext = createContext<ClientStorageProvider | null>(null);

export const StorageProviderContextProvider = StorageProviderContext.Provider;

export function useStorageProvider(): ClientStorageProvider {
  const provider = useContext(StorageProviderContext);
  if (!provider) {
    throw new Error(
      'useStorageProvider must be used within a StorageProviderContextProvider'
    );
  }
  return provider;
}
