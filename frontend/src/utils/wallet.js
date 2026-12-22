import { BrowserProvider, formatEther } from 'ethers'

const SEPOLIA_CHAIN_ID = '0xaa36a7'
export const SEPOLIA_CHAIN_ID_DECIMAL = '11155111'

export function normalizeChainId(rawChainId) {
  if (rawChainId === undefined || rawChainId === null || rawChainId === '') {
    return ''
  }

  try {
    return BigInt(rawChainId).toString()
  } catch {
    return String(rawChainId)
  }
}

export async function getSepoliaBalance(address) {
  if (!window.ethereum || !address) {
    return ''
  }

  const provider = new BrowserProvider(window.ethereum)
  const balanceWei = await provider.getBalance(address)
  return formatEther(balanceWei)
}

export async function getConnectedWalletState() {
  if (!window.ethereum) {
    return {
      address: '',
      chainId: '',
      isSepolia: false,
      balance: '',
    }
  }

  const accounts = await window.ethereum.request({
    method: 'eth_accounts',
  })

  const address = accounts?.[0] || ''
  const rawChainId = await window.ethereum.request({
    method: 'eth_chainId',
  })
  const chainId = normalizeChainId(rawChainId)
  const isSepolia = chainId === SEPOLIA_CHAIN_ID_DECIMAL

  if (!address) {
    return {
      address: '',
      chainId,
      isSepolia,
      balance: '',
    }
  }

  let balance = ''
  if (isSepolia) {
    balance = await getSepoliaBalance(address)
  }

  return {
    address,
    chainId,
    isSepolia,
    balance,
  }
}

export async function connectWallet() {
  if (!window.ethereum) {
    throw new Error('MetaMask is not installed')
  }

  // Ask MetaMask to switch to Sepolia
  try {
    await window.ethereum.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: SEPOLIA_CHAIN_ID }]
    })
  } catch (error) {
    console.error('Network switch error:', error)

    throw new Error(
      'Please switch MetaMask to Sepolia and try again.'
    )
  }

  const provider = new BrowserProvider(window.ethereum)

  // Connect to MetaMask
  const accounts = await provider.send('eth_requestAccounts', [])

  if (!accounts || accounts.length === 0) {
    throw new Error('No wallet account found')
  }

  const address = accounts[0]

  // Get network AFTER switching
  const network = await provider.getNetwork()
  const chainId = network.chainId.toString()

  // Confirm Sepolia
  if (chainId !== '11155111') {
    throw new Error(
      'Wrong network. Please switch MetaMask to Sepolia.'
    )
  }

  // Get Sepolia ETH balance
  const balanceWei = await provider.getBalance(address)
  const balance = formatEther(balanceWei)

  return {
    provider,
    address,
    chainId,
    balance
  }
}