import { createContext, useContext, useEffect, useRef, useState } from 'react'
import {
  connectWallet,
  getConnectedWalletState,
  getSepoliaBalance,
  normalizeChainId,
  SEPOLIA_CHAIN_ID_DECIMAL,
} from '../utils/wallet'

const WalletContext = createContext(null)
const DISCONNECT_STORAGE_KEY = 'defilend_wallet_disconnected'
const WRONG_NETWORK_ERROR = 'Wrong network. Please switch MetaMask to Sepolia.'

export function WalletProvider({ children }) {
  const [walletAddress, setWalletAddress] = useState('')
  const [walletBalance, setWalletBalance] = useState('')
  const [walletError, setWalletError] = useState('')
  const [chainId, setChainId] = useState('')

  const walletAddressRef = useRef('')
  walletAddressRef.current = walletAddress

  const isSepolia = chainId === SEPOLIA_CHAIN_ID_DECIMAL

  useEffect(() => {
    const ethereum = window.ethereum
    if (!ethereum) return

    let isMounted = true

    const restoreWalletSession = async () => {
      try {
        if (sessionStorage.getItem(DISCONNECT_STORAGE_KEY) === '1') {
          return
        }

        const state = await getConnectedWalletState()
        if (!isMounted || !state.address) return

        setWalletAddress(state.address)
        setChainId(state.chainId)
        setWalletBalance(state.balance)
        setWalletError(state.isSepolia ? '' : WRONG_NETWORK_ERROR)
      } catch (error) {
        console.error('Failed to restore wallet session:', error)
      }
    }

    restoreWalletSession()

    const handleAccountsChanged = async (accounts) => {
      const nextAddress = accounts?.[0] || ''

      if (!nextAddress) {
        setWalletAddress('')
        setWalletBalance('')
        setWalletError('')
        return
      }

      if (sessionStorage.getItem(DISCONNECT_STORAGE_KEY) === '1' && !walletAddressRef.current) {
        return
      }

      try {
        const state = await getConnectedWalletState()
        if (!isMounted) return

        setWalletAddress(state.address || nextAddress)
        setChainId(state.chainId)
        setWalletBalance(state.balance)
        setWalletError(state.isSepolia ? '' : WRONG_NETWORK_ERROR)
      } catch (error) {
        console.error('Failed to update wallet account:', error)
        if (isMounted) {
          setWalletAddress(nextAddress)
          setWalletBalance('')
        }
      }
    }

    const handleChainChanged = async (rawChainId) => {
      const nextChainId = normalizeChainId(rawChainId)
      const nextIsSepolia = nextChainId === SEPOLIA_CHAIN_ID_DECIMAL

      setChainId(nextChainId)

      const currentAddress = walletAddressRef.current
      if (!currentAddress) {
        setWalletBalance('')
        setWalletError('')
        return
      }

      if (!nextIsSepolia) {
        setWalletBalance('')
        setWalletError(WRONG_NETWORK_ERROR)
        return
      }

      setWalletError('')
      try {
        const balance = await getSepoliaBalance(currentAddress)
        if (isMounted) {
          setWalletBalance(balance)
        }
      } catch (error) {
        console.error('Failed to fetch Sepolia balance after network switch:', error)
        if (isMounted) {
          setWalletBalance('')
        }
      }
    }

    ethereum.on?.('accountsChanged', handleAccountsChanged)
    ethereum.on?.('chainChanged', handleChainChanged)

    return () => {
      isMounted = false
      ethereum.removeListener?.('accountsChanged', handleAccountsChanged)
      ethereum.removeListener?.('chainChanged', handleChainChanged)
    }
  }, [])

  const handleConnectWallet = async () => {
    try {
      sessionStorage.removeItem(DISCONNECT_STORAGE_KEY)
      setWalletError('')

      const wallet = await connectWallet()

      setWalletAddress(wallet.address)
      setWalletBalance(wallet.balance ?? '')
      setChainId(wallet.chainId || SEPOLIA_CHAIN_ID_DECIMAL)

      return wallet
    } catch (error) {
      console.error(error)
      setWalletError(error.message)
      throw error
    }
  }

  const disconnectWallet = () => {
    sessionStorage.setItem(DISCONNECT_STORAGE_KEY, '1')
    setWalletAddress('')
    setWalletBalance('')
    setWalletError('')
    setChainId('')
  }

  return (
    <WalletContext.Provider
      value={{
        walletAddress,
        walletBalance,
        walletError,
        chainId,
        isSepolia,
        connectWallet: handleConnectWallet,
        disconnectWallet,
      }}
    >
      {children}
    </WalletContext.Provider>
  )
}

export function useWallet() {
  const context = useContext(WalletContext)

  if (!context) {
    throw new Error(
      'useWallet must be used inside WalletProvider'
    )
  }

  return context
}