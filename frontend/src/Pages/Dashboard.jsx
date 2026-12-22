import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  BrowserProvider,
  Contract,
  JsonRpcProvider,
  MaxUint256,
  formatEther,
  formatUnits,
  id,
} from 'ethers'

import { useWallet } from '../context/WalletContext'
import { useRisk } from '../context/RiskContext'
import { predictRisk } from '../utils/riskApi'

import {
  LENDING_POOL_ADDRESS,
  LENDING_POOL_ABI,
} from '../utils/contracts'

const SEPOLIA_CHAIN_ID = 11155111n
const SEPOLIA_LOGS_RPC_URL = 'https://sepolia.gateway.tenderly.co'
const SEPOLIA_ETHERSCAN_TX_URL = 'https://sepolia.etherscan.io/tx/'

const PRICE_FEED_ABI = [
  'function latestAnswer() view returns (int256)',
  'function decimals() view returns (uint8)',
]

const TOPIC_COLLATERAL_DEPOSITED = id('CollateralDeposited(address,uint256)')
const TOPIC_COLLATERAL_WITHDRAWN = id('CollateralWithdrawn(address,uint256)')
const TOPIC_BORROWED = id('Borrowed(address,uint256)')
const TOPIC_REPAID = id('Repaid(address,uint256)')
const RECENT_LOG_TOPICS = [
  TOPIC_COLLATERAL_DEPOSITED,
  TOPIC_COLLATERAL_WITHDRAWN,
  TOPIC_BORROWED,
  TOPIC_REPAID,
]

function topicToAddress(topic) {
  if (!topic) return ''
  return `0x${topic.slice(-40)}`.toLowerCase()
}

function readDataWord(data, index = 0) {
  if (!data) return 0n
  const start = 2 + index * 64
  const word = data.slice(start, start + 64)
  return word ? BigInt(`0x${word}`) : 0n
}

function getHealthFactorMeta(healthFactor) {
  if (healthFactor === null) {
    return {
      label: 'No Debt',
      tone: 'neutral',
      note: 'No outstanding debt',
    }
  }

  if (healthFactor > 2.0) {
    return {
      label: 'Very Healthy',
      tone: 'safe',
      note: 'Liquidates below 1.0',
    }
  }

  if (healthFactor >= 1.5) {
    return {
      label: 'Healthy',
      tone: 'safe',
      note: 'Liquidates below 1.0',
    }
  }

  if (healthFactor > 1.0) {
    return {
      label: 'At Risk',
      tone: 'warning',
      note: 'Liquidates below 1.0',
    }
  }

  return {
    label: 'Liquidation Risk',
    tone: 'danger',
    note: 'Eligible for liquidation (HF < 1.0)',
  }
}

function getRiskTone(riskLevel) {
  const normalized = String(riskLevel || '').toLowerCase()

  if (normalized.includes('high')) return 'danger'
  if (normalized.includes('medium') || normalized.includes('moderate')) {
    return 'warning'
  }
  if (normalized.includes('low')) return 'safe'

  return 'neutral'
}


function Dashboard() {
  const navigate = useNavigate()

  const {
    walletAddress,
    walletError,
    isSepolia,
    connectWallet,
  } = useWallet()

  const { riskData, setRiskData } = useRisk()

  // Personal wallet & position metrics
  const [walletBalance, setWalletBalance] = useState('0')
  const [collateral, setCollateral] = useState('0')
  const [principalBorrowed, setPrincipalBorrowed] = useState('0')
  const [borrowed, setBorrowed] = useState('0')
  const [collateralValueUsd, setCollateralValueUsd] = useState('0')
  const [availableBorrow, setAvailableBorrow] = useState('0')
  const [healthFactor, setHealthFactor] = useState(null)
  const [hasPosition, setHasPosition] = useState(false)

  // Global protocol metrics
  const [protocolEthLocked, setProtocolEthLocked] = useState('0')
  const [protocolTvlUsd, setProtocolTvlUsd] = useState(null)
  const [ethUsdPrice, setEthUsdPrice] = useState(null)
  const [protocolMaxLtv, setProtocolMaxLtv] = useState(70)
  const [protocolInterestRate, setProtocolInterestRate] = useState(10)
  const [protocolLiqBonus, setProtocolLiqBonus] = useState(5)

  // Recent user transactions
  const [recentTransactions, setRecentTransactions] = useState([])
  const [recentTxLoading, setRecentTxLoading] = useState(false)
  const [recentTxError, setRecentTxError] = useState('')

  const [loading, setLoading] = useState(false)
  const [dashboardError, setDashboardError] = useState('')
  const [aiUnavailable, setAiUnavailable] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)

  const requestIdRef = useRef(0)

  const resetPositionState = useCallback(() => {
    setWalletBalance('0')
    setCollateral('0')
    setPrincipalBorrowed('0')
    setBorrowed('0')
    setCollateralValueUsd('0')
    setAvailableBorrow('0')
    setHealthFactor(null)
    setHasPosition(false)
    setProtocolEthLocked('0')
    setProtocolTvlUsd(null)
    setEthUsdPrice(null)
    setRecentTransactions([])
    setRecentTxError('')
    setAiUnavailable(false)
  }, [])


  /* ================================
     LOAD RECENT USER TRANSACTIONS
  ================================= */

  const loadRecentUserTransactions = useCallback(
    async (address, isCurrent) => {
      try {
        setRecentTxLoading(true)
        setRecentTxError('')

        const rpc = new JsonRpcProvider(
          SEPOLIA_LOGS_RPC_URL,
          Number(SEPOLIA_CHAIN_ID),
          { staticNetwork: true }
        )

        const latestBlock = await rpc.getBlockNumber()
        if (!isCurrent()) return

        const windowStart = Math.max(latestBlock - 10000, 0)
        const chunks = []
        for (let start = windowStart; start <= latestBlock; start += 1000) {
          chunks.push({
            fromBlock: start,
            toBlock: Math.min(start + 999, latestBlock),
          })
        }

        const results = await Promise.allSettled(
          chunks.map((chunk) =>
            rpc.getLogs({
              address: LENDING_POOL_ADDRESS,
              fromBlock: chunk.fromBlock,
              toBlock: chunk.toBlock,
              topics: [RECENT_LOG_TOPICS],
            })
          )
        )

        if (!isCurrent()) return

        const wallet = address.toLowerCase()
        const events = []

        for (const res of results) {
          if (res.status !== 'fulfilled') continue

          for (const log of res.value) {
            if (!log.topics || log.topics.length < 2) continue
            const topic = log.topics[0]
            const user = topicToAddress(log.topics[1])
            if (user !== wallet) continue

            const logIndex = log.index ?? log.logIndex ?? 0

            if (topic === TOPIC_COLLATERAL_DEPOSITED) {
              const wei =
                log.topics.length >= 3
                  ? BigInt(log.topics[2])
                  : readDataWord(log.data, 0)
              events.push({
                id: `${log.transactionHash}-${logIndex}`,
                type: 'Deposit',
                amount: `${Number(formatEther(wei)).toFixed(6)} ETH`,
                blockNumber: log.blockNumber,
                logIndex,
                hash: log.transactionHash,
              })
            } else if (topic === TOPIC_COLLATERAL_WITHDRAWN) {
              const wei = readDataWord(log.data, 0)
              events.push({
                id: `${log.transactionHash}-${logIndex}`,
                type: 'Withdraw',
                amount: `${Number(formatEther(wei)).toFixed(6)} ETH`,
                blockNumber: log.blockNumber,
                logIndex,
                hash: log.transactionHash,
              })
            } else if (topic === TOPIC_BORROWED) {
              const raw = readDataWord(log.data, 0)
              events.push({
                id: `${log.transactionHash}-${logIndex}`,
                type: 'Borrow',
                amount: `${Number(formatUnits(raw, 6)).toFixed(4)} USDC`,
                blockNumber: log.blockNumber,
                logIndex,
                hash: log.transactionHash,
              })
            } else if (topic === TOPIC_REPAID) {
              const raw = readDataWord(log.data, 0)
              events.push({
                id: `${log.transactionHash}-${logIndex}`,
                type: 'Repay',
                amount: `${Number(formatUnits(raw, 6)).toFixed(4)} USDC`,
                blockNumber: log.blockNumber,
                logIndex,
                hash: log.transactionHash,
              })
            }
          }
        }

        events.sort((a, b) => {
          if (b.blockNumber !== a.blockNumber) {
            return b.blockNumber - a.blockNumber
          }
          return b.logIndex - a.logIndex
        })

        const recentSlice = events.slice(0, 4)
        const blockCache = new Map()

        await Promise.all(
          recentSlice.map(async (item) => {
            if (!blockCache.has(item.blockNumber)) {
              const blk = await rpc.getBlock(item.blockNumber)
              blockCache.set(
                item.blockNumber,
                blk
                  ? new Date(Number(blk.timestamp) * 1000).toLocaleDateString()
                  : '--'
              )
            }
          })
        )

        if (!isCurrent()) return

        setRecentTransactions(
          recentSlice.map((item) => ({
            ...item,
            date: blockCache.get(item.blockNumber) || '--',
          }))
        )
      } catch (txError) {
        console.error('Recent transaction lookup warning:', txError)
        if (isCurrent()) {
          setRecentTransactions([])
          setRecentTxError('Recent event history unavailable right now.')
        }
      } finally {
        if (isCurrent()) {
          setRecentTxLoading(false)
        }
      }
    },
    []
  )


  /* ================================
     LOAD CONTRACT DATA
  ================================= */

  const loadDashboardData = useCallback(
    async (address, requestId) => {
      const isCurrent = () => requestId === requestIdRef.current

      if (!window.ethereum) {
        throw new Error('MetaMask is not installed.')
      }

      const provider = new BrowserProvider(window.ethereum)
      const network = await provider.getNetwork()

      if (!isCurrent()) return

      if (network.chainId !== SEPOLIA_CHAIN_ID) {
        resetPositionState()
        setDashboardError('')
        return
      }

      const lendingPool = new Contract(
        LENDING_POOL_ADDRESS,
        LENDING_POOL_ABI,
        provider
      )

      const [
        balanceWei,
        poolEthWei,
        loan,
        currentDebtWei,
        collateralValueWei,
        rawHealthFactor,
        maxBorrowWei,
        rawMaxLtv,
        rawInterestRate,
        rawLiqBonus,
        priceFeedAddress,
      ] = await Promise.all([
        provider.getBalance(address),
        provider.getBalance(LENDING_POOL_ADDRESS),
        lendingPool.loans(address),
        lendingPool.getCurrentDebt(address),
        lendingPool.getCollateralValue(address),
        lendingPool.getHealthFactor(address),
        lendingPool.getMaxBorrowAmount(address),
        lendingPool.MAX_LTV(),
        lendingPool.INTEREST_RATE(),
        lendingPool.LIQUIDATION_BONUS(),
        lendingPool.priceFeed(),
      ])

      if (!isCurrent()) return

      // Read Chainlink/oracle ETH price to compute real protocol ETH TVL
      let feedEthUsd = null
      try {
        if (priceFeedAddress && priceFeedAddress !== '0x0000000000000000000000000000000000000000') {
          const feed = new Contract(priceFeedAddress, PRICE_FEED_ABI, provider)
          const [rawPrice, rawDecimals] = await Promise.all([
            feed.latestAnswer(),
            feed.decimals(),
          ])
          if (rawPrice > 0n) {
            feedEthUsd = Number(formatUnits(rawPrice, Number(rawDecimals)))
          }
        }
      } catch (priceErr) {
        console.warn('Could not read price feed:', priceErr)
      }

      if (!isCurrent()) return

      const collateralWei = loan.collateralAmount ?? loan[0] ?? 0n
      const principalWei = loan.borrowedAmount ?? loan[1] ?? 0n
      const startTimeRaw = loan.startTime ?? loan[2] ?? 0n
      const active = Boolean(loan.active ?? loan[3] ?? false)

      const availableBorrowWei =
        maxBorrowWei > currentDebtWei
          ? maxBorrowWei - currentDebtWei
          : 0n

      const collateralEthStr = formatEther(collateralWei)
      const principalUsdcStr = formatUnits(principalWei, 6)
      const currentDebtUsdcStr = formatUnits(currentDebtWei, 6)
      const collateralUsdStr = formatEther(collateralValueWei)
      const maxBorrowUsdcStr = formatUnits(maxBorrowWei, 6)
      const availableBorrowStr = formatUnits(availableBorrowWei, 6)
      const poolEthStr = formatEther(poolEthWei)
      const poolEthNum = Number(poolEthStr) || 0

      const parsedHealthFactor =
        rawHealthFactor === MaxUint256 || rawHealthFactor >= MaxUint256
          ? null
          : Number(formatEther(rawHealthFactor))

      setWalletBalance(formatEther(balanceWei))
      setCollateral(collateralEthStr)
      setPrincipalBorrowed(principalUsdcStr)
      setBorrowed(currentDebtUsdcStr)
      setCollateralValueUsd(collateralUsdStr)
      setAvailableBorrow(availableBorrowStr)
      setHealthFactor(parsedHealthFactor)
      setHasPosition(
        active || collateralWei > 0n || currentDebtWei > 0n
      )

      setProtocolEthLocked(poolEthStr)
      setEthUsdPrice(feedEthUsd)
      setProtocolTvlUsd(
        feedEthUsd !== null ? poolEthNum * feedEthUsd : null
      )
      setProtocolMaxLtv(Number(rawMaxLtv) || 70)
      setProtocolInterestRate(Number(rawInterestRate) || 10)
      setProtocolLiqBonus(Number(rawLiqBonus) || 5)
      setDashboardError('')

      // Kick off recent logs fetch asynchronously without blocking Dashboard cards
      loadRecentUserTransactions(address, isCurrent)

      const collateralEthNum = Number(collateralEthStr) || 0
      const collateralUsdNum = Number(collateralUsdStr) || 0
      const principalUsdcNum = Number(principalUsdcStr) || 0
      const currentDebtUsdcNum = Number(currentDebtUsdcStr) || 0
      const maxBorrowUsdcNum = Number(maxBorrowUsdcStr) || 0

      if (collateralEthNum <= 0 || currentDebtUsdcNum <= 0) {
        setRiskData(null)
        setAiUnavailable(false)
        return
      }

      const derivedEthPrice =
        feedEthUsd ??
        (collateralEthNum > 0 ? collateralUsdNum / collateralEthNum : 0)
      const currentLtvPercent =
        collateralUsdNum > 0
          ? (currentDebtUsdcNum / collateralUsdNum) * 100
          : 0
      const durationDays =
        startTimeRaw && Number(startTimeRaw) > 0
          ? Math.max(
              0,
              (Math.floor(Date.now() / 1000) -
                Number(startTimeRaw)) /
                86400
            )
          : 0
      const interestUsdc = Math.max(
        0,
        currentDebtUsdcNum - principalUsdcNum
      )

      try {
        const aiResult = await predictRisk({
          collateral_eth: collateralEthNum,
          eth_price_usd: derivedEthPrice,
          collateral_usd: collateralUsdNum,
          borrowed_usdc: principalUsdcNum,
          ltv: currentLtvPercent / 100,
          loan_duration_days: durationDays,
          interest_usdc: interestUsdc,
          current_debt_usdc: currentDebtUsdcNum,
          max_borrow_usdc: maxBorrowUsdcNum,
          health_factor:
            parsedHealthFactor !== null &&
            Number.isFinite(parsedHealthFactor)
              ? parsedHealthFactor
              : 10,
        })

        if (!isCurrent()) return

        setRiskData({
          walletAddress: address,
          riskLevel: aiResult.risk_level,
          riskScore: aiResult.risk_score,
          probabilities: aiResult.probabilities || {
            low: 0,
            medium: 0,
            high: 0,
          },
          riskFactors: aiResult.risk_factors || [],
          recommendation: aiResult.recommendation || '',
          collateralETH: collateralEthNum,
          collateralUSD: collateralUsdNum,
          principalBorrowedUSDC: principalUsdcNum,
          currentDebtUSDC: currentDebtUsdcNum,
          interestUSDC: interestUsdc,
          ltvPercent: currentLtvPercent,
          healthFactor: parsedHealthFactor ?? Infinity,
          loanDurationDays: durationDays,
        })
        setAiUnavailable(false)
      } catch (aiError) {
        console.error('Dashboard AI risk error:', aiError)

        if (!isCurrent()) return

        setRiskData(null)
        setAiUnavailable(true)
      }
    },
    [loadRecentUserTransactions, resetPositionState, setRiskData]
  )

  useEffect(() => {
    const requestId = ++requestIdRef.current

    if (!walletAddress || !isSepolia) {
      resetPositionState()
      setDashboardError('')
      setLoading(false)
      if (!walletAddress) {
        setRiskData(null)
      }
      return () => {
        requestIdRef.current += 1
      }
    }

    const loadData = async () => {
      try {
        setLoading(true)
        setDashboardError('')
        await loadDashboardData(walletAddress, requestId)
      } catch (error) {
        console.error('Failed to load dashboard:', error)

        if (requestId === requestIdRef.current) {
          resetPositionState()
          setDashboardError(
            'Unable to load on-chain dashboard data from Sepolia. Please try again.'
          )
        }
      } finally {
        if (requestId === requestIdRef.current) {
          setLoading(false)
        }
      }
    }

    loadData()

    return () => {
      requestIdRef.current += 1
    }
  }, [
    walletAddress,
    isSepolia,
    refreshTick,
    loadDashboardData,
    resetPositionState,
    setRiskData,
  ])


  /* ================================
     CALCULATIONS
  ================================= */

  const showLiveData = Boolean(
    walletAddress && isSepolia && !dashboardError
  )

  const collateralValue = Number(collateral) || 0
  const collateralUsdValue = Number(collateralValueUsd) || 0
  const principalBorrowedValue = Number(principalBorrowed) || 0
  const borrowedValue = Number(borrowed) || 0
  const availableBorrowValue = Number(availableBorrow) || 0
  const protocolEthLockedValue = Number(protocolEthLocked) || 0

  const netPosition = collateralUsdValue - borrowedValue

  const currentLtv =
    collateralUsdValue > 0
      ? (borrowedValue / collateralUsdValue) * 100
      : 0

  const ltvBarPercent =
    protocolMaxLtv > 0
      ? Math.min(100, Math.max(0, (currentLtv / protocolMaxLtv) * 100))
      : 0

  const hfMeta = getHealthFactorMeta(healthFactor)

  const healthBarPercent =
    !showLiveData || healthFactor === null
      ? 0
      : Math.min(100, Math.max(0, (healthFactor / 2) * 100))

  const activeRiskData =
    showLiveData &&
    healthFactor !== null &&
    riskData &&
    riskData.walletAddress?.toLowerCase() ===
      walletAddress?.toLowerCase()
      ? riskData
      : null

  const riskTone = activeRiskData
    ? getRiskTone(activeRiskData.riskLevel)
    : showLiveData && healthFactor !== null
      ? hfMeta.tone
      : 'neutral'

  const riskScoreValue =
    activeRiskData &&
    typeof activeRiskData.riskScore === 'number'
      ? Math.min(
          100,
          Math.max(0, Math.round(activeRiskData.riskScore))
        )
      : null

  const handleWalletAction = async () => {
    try {
      await connectWallet()
    } catch (error) {
      console.error('Wallet action error:', error)
    }
  }

  return (
    <div className="dashboard-page">

      {/* ================================
          PAGE HEADER
      ================================= */}

      <div className="page-header">
        <p className="eyebrow">
          OVERVIEW
        </p>

        <h1>
          Dashboard
        </h1>

        <p className="subtitle">
          Monitor Sepolia protocol parameters, your personal lending position,
          and AI-assisted collateral health.
        </p>
      </div>


      {/* ================================
          WALLET CONNECTION
      ================================= */}

      <section className="dashboard-section">

        <div className="dashboard-panel dashboard-wallet-panel">

          <div className="panel-header">

            <div>

              <p className="panel-eyebrow">
                WALLET
              </p>

              <h2>
                {walletAddress
                  ? `${walletAddress.slice(0, 6)}...${walletAddress.slice(-4)}`
                  : 'Wallet Not Connected'}
              </h2>

              <p>
                {walletAddress
                  ? isSepolia
                    ? 'Connected to Sepolia network.'
                    : 'Wrong network detected. Please switch MetaMask to Sepolia.'
                  : 'Connect your wallet to view your personal portfolio and live Sepolia protocol stats.'}
              </p>

            </div>

            {!walletAddress && (
              <button
                type="button"
                className="wallet-btn"
                onClick={handleWalletAction}
              >
                Connect Wallet
              </button>
            )}

            {walletAddress && !isSepolia && (
              <button
                type="button"
                className="wallet-btn"
                onClick={handleWalletAction}
              >
                Switch to Sepolia
              </button>
            )}

            {walletAddress && isSepolia && (
              <button
                type="button"
                className="secondary-btn dashboard-refresh-btn"
                onClick={() =>
                  setRefreshTick((prev) => prev + 1)
                }
                disabled={loading}
              >
                {loading ? 'Refreshing...' : 'Refresh'}
              </button>
            )}

          </div>

          {walletError && (
            <p className="wallet-error">
              {walletError}
            </p>
          )}

          {dashboardError && (
            <div className="dashboard-error-banner">
              <span>{dashboardError}</span>
              <button
                type="button"
                className="secondary-btn dashboard-retry-btn"
                onClick={() =>
                  setRefreshTick((prev) => prev + 1)
                }
                disabled={loading}
              >
                Retry
              </button>
            </div>
          )}

        </div>

      </section>


      {/* ================================
          PROTOCOL OVERVIEW (GLOBAL ON-CHAIN)
      ================================= */}

      <section className="dashboard-section">

        <div className="section-heading">
          <div>
            <h2>
              Protocol Overview
            </h2>

            <p>
              Global LendingPool contract parameters and pool ETH collateral on Sepolia.
            </p>
          </div>

          <span className={`online-badge ${!showLiveData ? 'online-badge--muted' : ''}`}>
            {showLiveData ? '● Sepolia Online' : '○ Awaiting Sepolia Wallet'}
          </span>
        </div>

        <div className="stats-grid">

          <div className="dashboard-card">
            <div className="card-top">
              <span className="card-label">Protocol ETH TVL</span>
              <span className="card-icon">◆</span>
            </div>
            <h3>
              {loading && walletAddress && isSepolia
                ? 'Loading...'
                : showLiveData
                  ? protocolTvlUsd !== null
                    ? `$${protocolTvlUsd.toFixed(2)}`
                    : `${protocolEthLockedValue.toFixed(4)} ETH`
                  : '--'}
            </h3>
            <p className="card-description">
              {showLiveData && !loading
                ? `${protocolEthLockedValue.toFixed(4)} ETH locked${
                    ethUsdPrice !== null ? ` @ $${ethUsdPrice.toFixed(2)}` : ''
                  }`
                : 'Total ETH locked in LendingPool'}
            </p>
          </div>

          <div className="dashboard-card">
            <div className="card-top">
              <span className="card-label">Interest Rate &amp; Max LTV</span>
              <span className="card-icon">%</span>
            </div>
            <h3>
              {loading && walletAddress && isSepolia
                ? 'Loading...'
                : showLiveData
                  ? `${protocolInterestRate}% / ${protocolMaxLtv}%`
                  : '-- %'}
            </h3>
            <p className="card-description">
              {showLiveData && !loading
                ? `APR: ${protocolInterestRate}% · Max LTV: ${protocolMaxLtv}% · Bonus: ${protocolLiqBonus}%`
                : 'Contract APR & borrowing cap'}
            </p>
          </div>

          <div className="dashboard-card">
            <div className="card-top">
              <span className="card-label">Global Protocol Debt</span>
              <span className="card-icon">≡</span>
            </div>
            <h3>
              Unavailable
            </h3>
            <p className="card-description">
              Contract stores loans per address (no global debt accumulator)
            </p>
          </div>

          <div className="dashboard-card">
            <div className="card-top">
              <span className="card-label">Borrowers &amp; Lenders</span>
              <span className="card-icon">◎</span>
            </div>
            <h3>
              Unavailable
            </h3>
            <p className="card-description">
              On-chain mapping does not track total user counts
            </p>
          </div>

        </div>

      </section>


      {/* ================================
          PERSONAL WALLET OVERVIEW
      ================================= */}

      <section className="dashboard-section">

        <div className="section-heading">

          <div>
            <h2>
              Personal Wallet Overview
            </h2>

            <p>
              Your individual wallet balance, deposited collateral, current debt, and borrowing limit.
            </p>
          </div>

          {loading && walletAddress && isSepolia && (
            <span className="dashboard-loading-pill">
              Loading live data...
            </span>
          )}

        </div>

        <div className="stats-grid">

          {/* ETH WALLET BALANCE */}
          <div className="dashboard-card">
            <div className="card-top">
              <span className="card-label">
                Wallet ETH Balance
              </span>
              <span className="card-icon">
                Ξ
              </span>
            </div>

            <h3>
              {loading && walletAddress && isSepolia
                ? 'Loading...'
                : showLiveData
                  ? `${Number(walletBalance).toFixed(6)} ETH`
                  : '-- ETH'}
            </h3>

            <p className="card-description">
              Spendable wallet ETH (separate from collateral)
            </p>
          </div>

          {/* DEPOSITED COLLATERAL */}
          <div className="dashboard-card">
            <div className="card-top">
              <span className="card-label">
                Deposited Collateral
              </span>
              <span className="card-icon">
                ↗
              </span>
            </div>

            <h3>
              {loading && walletAddress && isSepolia
                ? 'Loading...'
                : showLiveData
                  ? `${collateralValue.toFixed(6)} ETH`
                  : '-- ETH'}
            </h3>

            <p className="card-description">
              {showLiveData && !loading
                ? `USD value: $${collateralUsdValue.toFixed(2)}`
                : 'ETH deposited in LendingPool'}
            </p>
          </div>

          {/* CURRENT DEBT */}
          <div className="dashboard-card">
            <div className="card-top">
              <span className="card-label">
                Current Debt
              </span>
              <span className="card-icon">
                ↙
              </span>
            </div>

            <h3>
              {loading && walletAddress && isSepolia
                ? 'Loading...'
                : showLiveData
                  ? `${borrowedValue.toFixed(4)} USDC`
                  : '-- USDC'}
            </h3>

            <p className="card-description">
              {showLiveData && !loading
                ? `Principal: ${principalBorrowedValue.toFixed(2)} USDC · Avail: ${availableBorrowValue.toFixed(2)} USDC`
                : 'Outstanding USDC debt including interest'}
            </p>
          </div>

          {/* HEALTH FACTOR */}
          <div className="dashboard-card">
            <div className="card-top">
              <span className="card-label">
                Health Factor
              </span>
              <span className="card-icon">
                ♥
              </span>
            </div>

            <div className="dashboard-hf-value-row">
              <h3>
                {!walletAddress || !isSepolia || dashboardError
                  ? '--'
                  : loading
                    ? 'Loading...'
                    : healthFactor === null
                      ? 'No Debt'
                      : healthFactor.toFixed(2)}
              </h3>

              {showLiveData && !loading && (
                <span
                  className={`dashboard-hf-badge dashboard-hf-badge--${hfMeta.tone}`}
                >
                  {hfMeta.label}
                </span>
              )}
            </div>

            <p className="card-description">
              {!walletAddress
                ? 'Connect wallet to view health'
                : !isSepolia
                  ? 'Switch to Sepolia to view'
                  : dashboardError
                    ? 'Unavailable due to RPC error'
                    : loading
                      ? 'Fetching on-chain position...'
                      : hfMeta.note}
            </p>
          </div>

        </div>

      </section>


      {/* ================================
          POSITION + RISK + VISUALIZATIONS
      ================================= */}

      <section className="dashboard-section">

        <div className="dashboard-two-column">

          {/* POSITION + UTILIZATION */}
          <div className="dashboard-panel">

            <div className="panel-header">
              <div>
                <p className="panel-eyebrow">
                  POSITION &amp; UTILIZATION
                </p>

                <h2>
                  Your Position
                </h2>
              </div>

              <span className="status-badge">
                {!walletAddress
                  ? 'Not Connected'
                  : !isSepolia
                    ? 'Wrong Network'
                    : loading
                      ? 'Loading...'
                      : dashboardError
                        ? 'Unavailable'
                        : hasPosition
                          ? 'Active Position'
                          : 'No Position'}
              </span>
            </div>

            <div className="position-details">

              <div className="detail-row">
                <span>Deposited Collateral</span>
                <strong>
                  {showLiveData
                    ? `${collateralValue.toFixed(6)} ETH ($${collateralUsdValue.toFixed(2)})`
                    : '-- ETH'}
                </strong>
              </div>

              <div className="detail-row">
                <span>Principal / Current Debt</span>
                <strong>
                  {showLiveData
                    ? `${principalBorrowedValue.toFixed(2)} / ${borrowedValue.toFixed(4)} USDC`
                    : '-- USDC'}
                </strong>
              </div>

              <div className="detail-row">
                <span>Available Borrow Capacity</span>
                <strong>
                  {showLiveData
                    ? `${availableBorrowValue.toFixed(2)} USDC`
                    : '-- USDC'}
                </strong>
              </div>

              <div className="detail-row">
                <span>Current LTV / Max LTV</span>
                <strong>
                  {showLiveData
                    ? `${currentLtv.toFixed(2)}% / ${protocolMaxLtv}%`
                    : '-- %'}
                </strong>
              </div>

              <div className="detail-row">
                <span>Net Position</span>
                <strong>
                  {showLiveData
                    ? netPosition >= 0
                      ? `$${netPosition.toFixed(2)}`
                      : `-$${Math.abs(netPosition).toFixed(2)}`
                    : '--'}
                </strong>
              </div>

              <div className="detail-row">
                <span>Health Factor</span>
                <strong className="dashboard-detail-hf">
                  {!showLiveData
                    ? '--'
                    : healthFactor === null
                      ? 'No Debt'
                      : `${healthFactor.toFixed(2)} (${hfMeta.label})`}
                </strong>
              </div>

            </div>

            {showLiveData && !loading && (
              <div className="dashboard-mini-bars">
                <div className="dashboard-bar-row">
                  <div className="dashboard-bar-labels">
                    <span>Borrowing LTV Utilization</span>
                    <span>{ltvBarPercent.toFixed(1)}% of {protocolMaxLtv}% Limit</span>
                  </div>
                  <div className="dashboard-bar-track">
                    <div
                      className={`dashboard-bar-fill ${
                        ltvBarPercent >= 90
                          ? 'dashboard-bar-fill--danger'
                          : ltvBarPercent >= 70
                            ? 'dashboard-bar-fill--warning'
                            : 'dashboard-bar-fill--safe'
                      }`}
                      style={{ width: `${ltvBarPercent}%` }}
                    />
                  </div>
                </div>

                <div className="dashboard-bar-row">
                  <div className="dashboard-bar-labels">
                    <span>Health Factor Safety</span>
                    <span>
                      {healthFactor === null
                        ? 'No Debt'
                        : `${healthFactor.toFixed(2)} (${hfMeta.label})`}
                    </span>
                  </div>
                  <div className="dashboard-bar-track">
                    <div
                      className={`dashboard-bar-fill dashboard-bar-fill--${hfMeta.tone}`}
                      style={{ width: `${healthBarPercent}%` }}
                    />
                  </div>
                </div>
              </div>
            )}

          </div>


          {/* RISK STATUS */}
          <div className="dashboard-panel">

            <div className="panel-header">
              <div>
                <p className="panel-eyebrow">
                  RISK ANALYSIS
                </p>

                <h2>
                  Risk Status
                </h2>
              </div>

              <span
                className={`powered-badge dashboard-risk-pill dashboard-risk-pill--${riskTone}`}
              >
                {!walletAddress
                  ? 'PROTOCOL RISK'
                  : !isSepolia
                    ? 'WRONG NETWORK'
                    : dashboardError
                      ? 'UNAVAILABLE'
                      : loading
                        ? 'ANALYZING'
                        : healthFactor === null
                          ? 'NO DEBT'
                          : activeRiskData
                            ? activeRiskData.riskLevel.toUpperCase()
                            : aiUnavailable
                              ? 'AI OFFLINE'
                              : 'PROTOCOL RISK'}
              </span>
            </div>

            <div className="risk-summary">

              <div
                className={`dashboard-risk-circle dashboard-risk-circle--${riskTone}`}
                style={{
                  '--risk-progress':
                    riskScoreValue !== null
                      ? `${(riskScoreValue / 100) * 360}deg`
                      : '0deg',
                }}
              >
                <span>
                  {loading && walletAddress && isSepolia
                    ? '...'
                    : riskScoreValue !== null
                      ? riskScoreValue
                      : '--'}
                </span>

                <small>
                  {!showLiveData
                    ? 'Risk Score'
                    : healthFactor === null
                      ? 'No Debt'
                      : riskScoreValue !== null
                        ? 'AI Score / 100'
                        : aiUnavailable
                          ? 'AI Offline'
                          : 'Risk Score'}
                </small>
              </div>

              <div className="risk-info">
                <h3>
                  {!walletAddress
                    ? 'Wallet Disconnected'
                    : !isSepolia
                      ? 'Switch to Sepolia'
                      : dashboardError
                        ? 'Data Unavailable'
                        : loading
                          ? 'Analyzing Position...'
                          : healthFactor === null
                            ? 'No Debt'
                            : activeRiskData
                              ? `${activeRiskData.riskLevel} · HF ${healthFactor.toFixed(2)}`
                              : `${hfMeta.label} · HF ${healthFactor.toFixed(2)}`}
                </h3>

                <p>
                  {!walletAddress
                    ? 'Connect your wallet and create a lending position to receive your risk assessment.'
                    : !isSepolia
                      ? 'Switch MetaMask to Sepolia to load your on-chain position and risk status.'
                      : dashboardError
                        ? 'On-chain data failed to load. Retry to evaluate your position risk.'
                        : loading
                          ? 'Evaluating on-chain collateral, debt, and AI risk metrics...'
                          : healthFactor === null
                            ? collateralValue > 0
                              ? 'Collateral is supplied with zero debt. Borrow USDC to activate AI risk scoring.'
                              : 'Supply ETH collateral and borrow USDC to receive a live risk assessment.'
                            : activeRiskData
                              ? activeRiskData.recommendation ||
                                'AI risk score is calculated from your on-chain collateral, debt, LTV, duration, and health factor.'
                              : 'AI risk service is currently unavailable. Showing on-chain Health Factor safety status (liquidates at HF < 1.0).'}
                </p>

                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => navigate('/risk-analysis')}
                >
                  View Risk Analysis
                </button>
              </div>

            </div>

          </div>

        </div>

      </section>


      {/* ================================
          RECENT TRANSACTIONS
      ================================= */}

      <section className="dashboard-section">

        <div className="dashboard-panel dashboard-recent-panel">

          <div className="panel-header">
            <div>
              <p className="panel-eyebrow">
                RECENT ACTIVITY
              </p>

              <h2>
                Recent Sepolia Transactions
              </h2>
            </div>

            <button
              type="button"
              className="secondary-btn"
              onClick={() => navigate('/transactions')}
            >
              View All Transactions →
            </button>
          </div>

          {!walletAddress || !isSepolia ? (
            <p className="dashboard-recent-empty">
              Connect a Sepolia wallet to view your recent LendingPool event activity.
            </p>
          ) : recentTxLoading ? (
            <p className="dashboard-recent-empty">
              Loading recent Sepolia event logs...
            </p>
          ) : recentTxError ? (
            <p className="dashboard-recent-empty">
              {recentTxError}
            </p>
          ) : recentTransactions.length === 0 ? (
            <p className="dashboard-recent-empty">
              No LendingPool transactions recorded in the recent Sepolia blocks for this account.
            </p>
          ) : (
            <div className="dashboard-recent-list">
              {recentTransactions.map((tx) => (
                <div className="dashboard-recent-row" key={tx.id}>
                  <span className="dashboard-recent-type">{tx.type}</span>
                  <strong>{tx.amount}</strong>
                  <span className="dashboard-recent-date">
                    {tx.date} · Block #{tx.blockNumber}
                  </span>
                  <a
                    href={`${SEPOLIA_ETHERSCAN_TX_URL}${tx.hash}`}
                    target="_blank"
                    rel="noreferrer"
                    className="dashboard-recent-link"
                  >
                    {tx.hash.slice(0, 8)}...{tx.hash.slice(-6)} ↗
                  </a>
                </div>
              ))}
            </div>
          )}

        </div>

      </section>


      {/* ================================
          QUICK ACTIONS
      ================================= */}

      <section className="dashboard-section">

        <div className="section-heading">
          <div>
            <h2>
              Quick Actions
            </h2>

            <p>
              Navigate to lending, borrowing, analytics, and portfolio views.
            </p>
          </div>
        </div>

        <div className="quick-actions dashboard-quick-actions-grid">

          <button
            type="button"
            className="quick-action"
            onClick={() => navigate('/lend')}
          >
            <span className="quick-action-icon">↗</span>
            <span>
              <strong>Supply ETH</strong>
              <small>Deposit ETH collateral to LendingPool</small>
            </span>
            <span className="arrow">→</span>
          </button>

          <button
            type="button"
            className="quick-action"
            onClick={() => navigate('/lend')}
          >
            <span className="quick-action-icon">↘</span>
            <span>
              <strong>Withdraw ETH</strong>
              <small>Unlock collateral within LTV rules</small>
            </span>
            <span className="arrow">→</span>
          </button>

          <button
            type="button"
            className="quick-action"
            onClick={() => navigate('/borrow')}
          >
            <span className="quick-action-icon">↙</span>
            <span>
              <strong>Borrow USDC</strong>
              <small>Borrow up to {protocolMaxLtv}% LTV in USDC</small>
            </span>
            <span className="arrow">→</span>
          </button>

          <button
            type="button"
            className="quick-action"
            onClick={() => navigate('/repay')}
          >
            <span className="quick-action-icon">↻</span>
            <span>
              <strong>Repay USDC</strong>
              <small>Reduce debt &amp; improve Health Factor</small>
            </span>
            <span className="arrow">→</span>
          </button>

          <button
            type="button"
            className="quick-action"
            onClick={() => navigate('/portfolio')}
          >
            <span className="quick-action-icon">◎</span>
            <span>
              <strong>View Portfolio</strong>
              <small>Balances, visualizations &amp; LTV limits</small>
            </span>
            <span className="arrow">→</span>
          </button>

          <button
            type="button"
            className="quick-action"
            onClick={() => navigate('/risk-analysis')}
          >
            <span className="quick-action-icon">♥</span>
            <span>
              <strong>Risk Analysis</strong>
              <small>AI score &amp; liquidation thresholds</small>
            </span>
            <span className="arrow">→</span>
          </button>

          <button
            type="button"
            className="quick-action"
            onClick={() => navigate('/transactions')}
          >
            <span className="quick-action-icon">≡</span>
            <span>
              <strong>Transactions</strong>
              <small>Search Sepolia contract activity</small>
            </span>
            <span className="arrow">→</span>
          </button>

          <button
            type="button"
            className="quick-action"
            onClick={() => navigate('/markets')}
          >
            <span className="quick-action-icon">◆</span>
            <span>
              <strong>Markets</strong>
              <small>ETH collateral &amp; USDC borrow parameters</small>
            </span>
            <span className="arrow">→</span>
          </button>

        </div>

      </section>


      {/* ================================
          PROTOCOL INFORMATION
      ================================= */}

      <section className="dashboard-section">

        <div className="protocol-banner">

          <div className="protocol-banner-icon">
            ◆
          </div>

          <div>
            <h3>
              DeFiLend Protocol
            </h3>

            <p>
              Decentralized ETH-collateralized USDC lending powered by Ethereum Sepolia
              smart contracts, Chainlink ETH/USD price feeds, and AI risk scoring.
            </p>
          </div>

          <span className={`online-badge ${!showLiveData ? 'online-badge--muted' : ''}`}>
            {showLiveData ? '● Online' : '○ Disconnected'}
          </span>

        </div>

      </section>

    </div>
  )
}

export default Dashboard
