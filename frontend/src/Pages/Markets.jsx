import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  BrowserProvider,
  Contract,
  MaxUint256,
  formatEther,
  formatUnits,
} from 'ethers'

import { useWallet } from '../context/WalletContext'

import {
  LENDING_POOL_ADDRESS,
  LENDING_POOL_ABI,
} from '../utils/contracts'

const SEPOLIA_CHAIN_ID = 11155111n

const PRICE_FEED_ABI = [
  'function latestAnswer() view returns (int256)',
  'function decimals() view returns (uint8)',
]

// LendingPool.sol defines MAX_LTV = 70, INTEREST_RATE = 10, and LIQUIDATION_BONUS = 5
// as whole percentages (divided by 100 on-chain).
function toContractPercentage(rawValue) {
  const numeric = Number(rawValue)
  return Number.isFinite(numeric) ? numeric : 0
}

// Categorize Health Factor consistently while preserving LendingPool.sol's
// exact liquidation threshold (liquidate requires healthFactor < 1e18, i.e. < 1.0).
function getHealthStatus(isReady, healthFactor) {
  if (!isReady) {
    return null
  }

  if (healthFactor === null) {
    return {
      label: 'No Debt',
      tone: 'neutral',
      helper: 'No outstanding debt',
    }
  }

  if (healthFactor > 2.0) {
    return {
      label: 'Very Healthy',
      tone: 'healthy',
      helper: 'Very Healthy · Safe collateral buffer',
    }
  }

  if (healthFactor >= 1.5) {
    return {
      label: 'Healthy',
      tone: 'healthy',
      helper: 'Healthy · Liquidated only if HF < 1.0',
    }
  }

  if (healthFactor > 1.0) {
    return {
      label: 'At Risk',
      tone: 'warning',
      helper: 'At Risk · Liquidated if HF < 1.0',
    }
  }

  return {
    label: 'Liquidation Risk',
    tone: 'danger',
    helper: 'Liquidation Risk (contract liquidates at HF < 1.0)',
  }
}

function Markets() {
  const navigate = useNavigate()
  const {
    walletAddress,
    walletError,
    isSepolia,
    connectWallet,
  } = useWallet()

  // User-specific metrics
  const [userCollateralEth, setUserCollateralEth] = useState(0)
  const [collateralUsd, setCollateralUsd] = useState(0)
  const [debt, setDebt] = useState(0)
  const [maxBorrow, setMaxBorrow] = useState(0)
  const [healthFactor, setHealthFactor] = useState(null)

  // Global protocol metrics
  const [poolEthLocked, setPoolEthLocked] = useState(0)
  const [ethUsdPrice, setEthUsdPrice] = useState(null)
  const [maxLTV, setMaxLTV] = useState(0)
  const [interestRate, setInterestRate] = useState(0)
  const [liquidationBonus, setLiquidationBonus] = useState(0)

  const [loading, setLoading] = useState(false)
  const [marketError, setMarketError] = useState('')
  const [refreshTick, setRefreshTick] = useState(0)

  const requestIdRef = useRef(0)

  const resetMarketData = useCallback(() => {
    setUserCollateralEth(0)
    setCollateralUsd(0)
    setDebt(0)
    setMaxBorrow(0)
    setHealthFactor(null)
    setPoolEthLocked(0)
    setEthUsdPrice(null)
    setMaxLTV(0)
    setInterestRate(0)
    setLiquidationBonus(0)
  }, [])

  /* =========================================
     LOAD DATA FROM LENDINGPOOL
  ========================================= */

  const loadMarketData = useCallback(
    async (address, requestId) => {
      const isCurrent = () => requestId === requestIdRef.current

      if (!address) {
        return
      }

      if (!window.ethereum) {
        throw new Error('MetaMask is not installed.')
      }

      const provider = new BrowserProvider(window.ethereum)
      const network = await provider.getNetwork()

      if (!isCurrent()) return

      if (network.chainId !== SEPOLIA_CHAIN_ID) {
        resetMarketData()
        setMarketError('')
        return
      }

      const lendingPool = new Contract(
        LENDING_POOL_ADDRESS,
        LENDING_POOL_ABI,
        provider
      )

      const [
        poolEthWei,
        loan,
        collateralValueWei,
        currentDebtWei,
        maximumBorrowWei,
        rawHealth,
        rawMaxLtv,
        rawInterestRate,
        rawLiquidationBonus,
        priceFeedAddress,
      ] = await Promise.all([
        provider.getBalance(LENDING_POOL_ADDRESS),
        lendingPool.loans(address),
        lendingPool.getCollateralValue(address),
        lendingPool.getCurrentDebt(address),
        lendingPool.getMaxBorrowAmount(address),
        lendingPool.getHealthFactor(address),
        lendingPool.MAX_LTV(),
        lendingPool.INTEREST_RATE(),
        lendingPool.LIQUIDATION_BONUS(),
        lendingPool.priceFeed(),
      ])

      if (!isCurrent()) return

      let feedPriceUsd = null
      try {
        if (
          priceFeedAddress &&
          priceFeedAddress !== '0x0000000000000000000000000000000000000000'
        ) {
          const feed = new Contract(priceFeedAddress, PRICE_FEED_ABI, provider)
          const [rawPrice, rawDecimals] = await Promise.all([
            feed.latestAnswer(),
            feed.decimals(),
          ])
          if (rawPrice > 0n) {
            feedPriceUsd = Number(formatUnits(rawPrice, Number(rawDecimals)))
          }
        }
      } catch (priceErr) {
        console.warn('Could not read Chainlink feed on Markets:', priceErr)
      }

      if (!isCurrent()) return

      const loanCollateralWei = loan.collateralAmount ?? loan[0] ?? 0n

      setPoolEthLocked(Number(formatEther(poolEthWei)))
      setEthUsdPrice(feedPriceUsd)
      setUserCollateralEth(Number(formatEther(loanCollateralWei)))
      setCollateralUsd(Number(formatUnits(collateralValueWei, 18)))
      setDebt(Number(formatUnits(currentDebtWei, 6)))
      setMaxBorrow(Number(formatUnits(maximumBorrowWei, 6)))
      setHealthFactor(
        rawHealth === MaxUint256 || rawHealth >= MaxUint256
          ? null
          : Number(formatUnits(rawHealth, 18))
      )
      setMaxLTV(toContractPercentage(rawMaxLtv))
      setInterestRate(toContractPercentage(rawInterestRate))
      setLiquidationBonus(toContractPercentage(rawLiquidationBonus))
      setMarketError('')
    },
    [resetMarketData]
  )

  useEffect(() => {
    const requestId = ++requestIdRef.current

    if (!walletAddress || !isSepolia) {
      resetMarketData()
      setLoading(false)
      setMarketError('')
      return () => {
        requestIdRef.current += 1
      }
    }

    const load = async () => {
      try {
        setLoading(true)
        setMarketError('')
        await loadMarketData(walletAddress, requestId)
      } catch (error) {
        if (requestId !== requestIdRef.current) return

        console.error('Automatic market load error:', error)
        resetMarketData()
        setMarketError(
          error?.shortMessage ||
            error?.reason ||
            error?.message ||
            'Failed to load market data from Sepolia.'
        )
      } finally {
        if (requestId === requestIdRef.current) {
          setLoading(false)
        }
      }
    }

    load()

    return () => {
      requestIdRef.current += 1
    }
  }, [walletAddress, isSepolia, refreshTick, loadMarketData, resetMarketData])

  const isReady = Boolean(walletAddress && isSepolia && !marketError)
  const poolTvlUsd = ethUsdPrice !== null ? poolEthLocked * ethUsdPrice : null
  const availableBorrow = Math.max(0, maxBorrow - debt)
  const userLtv = collateralUsd > 0 ? (debt / collateralUsd) * 100 : 0
  const userBorrowUtilization =
    maxBorrow > 0 ? Math.min(100, (debt / maxBorrow) * 100) : 0
  const collateralRatio =
    debt > 0 && collateralUsd > 0 ? (collateralUsd / debt) * 100 : null

  const healthStatus = getHealthStatus(isReady, healthFactor)

  const handleWalletAction = async () => {
    try {
      await connectWallet()
    } catch (error) {
      console.error('Wallet connection error:', error)
    }
  }

  return (
    <div className="markets-page">

      {/* =====================================
          PAGE HEADER
      ===================================== */}

      <div className="markets-header">

        <div>
          <p className="eyebrow">
            OVERVIEW
          </p>

          <h1>
            Markets
          </h1>

          <p className="subtitle">
            Inspect Sepolia protocol parameters, ETH collateral rules, USDC borrowing capacity, and your live account risk.
          </p>
        </div>

        <div className="market-header-controls">
          <div className="market-network">
            <span
              className={`network-dot ${
                !walletAddress
                  ? 'market-dot--neutral'
                  : !isSepolia
                    ? 'wrong'
                    : ''
              }`}
            ></span>

            <span>
              {!walletAddress
                ? 'Wallet Disconnected'
                : !isSepolia
                  ? 'Wrong Network'
                  : 'Ethereum Sepolia'}
            </span>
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
              className="secondary-btn"
              onClick={() => setRefreshTick((prev) => prev + 1)}
              disabled={loading}
            >
              {loading ? 'Refreshing...' : 'Refresh'}
            </button>
          )}
        </div>

      </div>


      {/* =====================================
          WALLET & ERROR STATE
      ===================================== */}

      {marketError && (
        <div className="market-feedback market-feedback--error">
          <span>{marketError}</span>
          <button
            type="button"
            className="secondary-btn"
            onClick={() => setRefreshTick((prev) => prev + 1)}
            disabled={loading}
          >
            Retry
          </button>
        </div>
      )}

      {walletError && (
        <p className="wallet-error">
          {walletError}
        </p>
      )}

      {loading && walletAddress && isSepolia && (
        <div className="market-feedback market-feedback--loading">
          Loading live Sepolia market parameters and user position...
        </div>
      )}


      {/* =====================================
          PROTOCOL-WIDE PARAMETERS (ON-CHAIN)
      ===================================== */}

      <section className="markets-panel">
        <div className="markets-panel-header">
          <div>
            <p className="risk-card-label">MARKET-WIDE CONTRACT STATE</p>
            <h2>Sepolia Protocol Parameters</h2>
          </div>

          <span className="market-live-badge">
            {isReady ? 'ON-CHAIN CONTRACT' : 'SEPOLIA REQUIRED'}
          </span>
        </div>

        <div className="market-params-grid">
          <div className="market-overview-card">
            <span>Pool ETH Collateral Locked</span>
            <strong>
              {loading && walletAddress && isSepolia
                ? 'Loading...'
                : isReady
                  ? `${poolEthLocked.toFixed(4)} ETH`
                  : '-- ETH'}
            </strong>
            <small>
              {isReady && poolTvlUsd !== null
                ? `TVL: $${poolTvlUsd.toFixed(2)} (@ $${ethUsdPrice.toFixed(2)}/ETH)`
                : 'Contract ETH balance held across users'}
            </small>
          </div>

          <div className="market-overview-card">
            <span>Max LTV &amp; Liq. Threshold</span>
            <strong>
              {isReady ? `${maxLTV}%` : '-- %'}
            </strong>
            <small>
              Liquidation occurs at HF &lt; 1.0 ({isReady ? `+${liquidationBonus}%` : '5%'} bonus)
            </small>
          </div>

          <div className="market-overview-card">
            <span>USDC Borrow APR</span>
            <strong>
              {isReady ? `${interestRate}%` : '-- %'}
            </strong>
            <small>Annualized borrow rate in LendingPool.sol</small>
          </div>

          <div className="market-overview-card">
            <span>Global Borrowed &amp; Utilization</span>
            <strong>Unavailable</strong>
            <small>
              LendingPool stores debt per user (no global total borrowed counter)
            </small>
          </div>
        </div>
      </section>


      {/* =====================================
          CONNECTED USER POSITION OVERVIEW
      ===================================== */}

      <section className="market-overview">

        <div className="market-overview-card">
          <span>Your Collateral Value</span>
          <strong>
            {loading && walletAddress && isSepolia
              ? 'Loading...'
              : isReady
                ? `$${collateralUsd.toFixed(2)}`
                : '--'}
          </strong>
          <small>
            {isReady
              ? `${userCollateralEth.toFixed(6)} ETH deposited by your wallet`
              : 'USD value of your deposited ETH collateral'}
          </small>
        </div>

        <div className="market-overview-card">
          <span>Your Current Debt</span>
          <strong>
            {loading && walletAddress && isSepolia
              ? 'Loading...'
              : isReady
                ? `${debt.toFixed(4)} USDC`
                : '-- USDC'}
          </strong>
          <small>
            {isReady
              ? collateralRatio !== null
                ? `LTV: ${userLtv.toFixed(2)}% · Ratio: ${
                    collateralRatio > 1000
                      ? `${(collateralRatio / 100).toFixed(0)}×`
                      : `${collateralRatio.toFixed(1)}%`
                  }`
                : 'No active USDC borrowing'
              : 'Your outstanding USDC borrowing'}
          </small>
        </div>

        <div className="market-overview-card">
          <span>Available Borrow Capacity</span>
          <strong>
            {loading && walletAddress && isSepolia
              ? 'Loading...'
              : isReady
                ? `${availableBorrow.toFixed(2)} USDC`
                : '-- USDC'}
          </strong>
          <small>
            {isReady
              ? `Max Limit: ${maxBorrow.toFixed(2)} USDC (${userBorrowUtilization.toFixed(1)}% used)`
              : 'Remaining capacity under 70% LTV'}
          </small>
        </div>

        <div className="market-overview-card">
          <div className="market-hf-header">
            <span>Your Health Factor</span>

            {healthStatus && (
              <div className={`market-hf-badge ${healthStatus.tone}`}>
                {healthStatus.label}
              </div>
            )}
          </div>

          <strong className={healthStatus ? `market-hf-value ${healthStatus.tone}` : ''}>
            {!isReady
              ? '--'
              : loading
                ? 'Loading...'
                : healthFactor === null
                  ? 'No Debt'
                  : healthFactor.toFixed(2)}
          </strong>

          <small>
            {healthStatus ? healthStatus.helper : 'Your loan safety indicator'}
          </small>
        </div>

      </section>


      {/* =====================================
          LENDING & BORROWING MARKETS
      ===================================== */}

      <section className="markets-panel">

        <div className="markets-panel-header">

          <div>
            <p className="risk-card-label">
              SUPPORTED ASSETS
            </p>

            <h2>
              Available Markets
            </h2>
          </div>

          <span className="market-live-badge">
            SEPOLIA PROTOCOL
          </span>

        </div>


        {/* =================================
            ETH COLLATERAL MARKET
        ================================= */}

        <div className="asset-market-card">

          <div className="asset-information">
            <div className="eth-market-icon">
              Ξ
            </div>

            <div>
              <h3>Ethereum</h3>
              <span>ETH · Collateral Asset (Supply / Withdraw)</span>
            </div>
          </div>

          <div className="market-stat">
            <span>ELIGIBILITY</span>
            <strong>Collateral Only</strong>
          </div>

          <div className="market-stat">
            <span>MAX LTV</span>
            <strong>{isReady ? `${maxLTV}%` : '-- %'}</strong>
          </div>

          <div className="market-stat">
            <span>LIQ. BONUS</span>
            <strong>{isReady ? `${liquidationBonus}%` : '-- %'}</strong>
          </div>

          <div className="market-stat">
            <span>YOUR COLLATERAL</span>
            <strong>
              {isReady
                ? `$${collateralUsd.toFixed(2)} (${userCollateralEth.toFixed(4)} ETH)`
                : '--'}
            </strong>
          </div>

          <div className="market-action">
            <button
              type="button"
              className="market-action-btn"
              onClick={() => navigate('/lend')}
            >
              Supply ETH
            </button>
          </div>

        </div>


        {/* =================================
            USDC BORROWING MARKET
        ================================= */}

        <div className="asset-market-card">

          <div className="asset-information">
            <div className="eth-market-icon market-usdc-icon">
              $
            </div>

            <div>
              <h3>USD Coin (MockUSDC)</h3>
              <span>USDC · Borrowing Asset (Borrow / Repay)</span>
            </div>
          </div>

          <div className="market-stat">
            <span>ELIGIBILITY</span>
            <strong>Borrow Only</strong>
          </div>

          <div className="market-stat">
            <span>BORROW APR</span>
            <strong>{isReady ? `${interestRate}%` : '-- %'}</strong>
          </div>

          <div className="market-stat">
            <span>YOUR DEBT</span>
            <strong>{isReady ? `${debt.toFixed(4)} USDC` : '-- USDC'}</strong>
          </div>

          <div className="market-stat">
            <span>YOUR AVAILABLE</span>
            <strong>
              {isReady ? `${availableBorrow.toFixed(2)} USDC` : '-- USDC'}
            </strong>
          </div>

          <div className="market-action market-action-group">
            <button
              type="button"
              className="market-action-btn"
              onClick={() => navigate('/borrow')}
              disabled={!isReady || availableBorrow <= 0}
              title={
                !isReady
                  ? 'Connect Sepolia wallet first'
                  : availableBorrow <= 0
                    ? 'Supply ETH collateral first to unlock borrowing capacity'
                    : 'Borrow USDC against ETH collateral'
              }
            >
              Borrow USDC
            </button>

            <button
              type="button"
              className="market-action-btn market-action-btn--secondary"
              onClick={() => navigate('/repay')}
              disabled={!isReady || debt <= 0}
            >
              Repay
            </button>
          </div>

        </div>


        {/* =================================
            QUICK NAVIGATION LINKS
        ================================= */}

        <div className="market-quick-links">
          <button
            type="button"
            className="secondary-btn"
            onClick={() => navigate('/portfolio')}
          >
            View Portfolio →
          </button>

          <button
            type="button"
            className="secondary-btn"
            onClick={() => navigate('/risk-analysis')}
          >
            View Risk Analysis →
          </button>

          <button
            type="button"
            className="secondary-btn"
            onClick={() => navigate('/lend')}
          >
            Manage ETH Collateral →
          </button>
        </div>

      </section>


      {/* =====================================
          MARKET INFORMATION
      ===================================== */}

      <section className="market-info">

        <div className="market-info-icon">
          i
        </div>

        <div>
          <p className="risk-card-label">
            MARKET RULES
          </p>

          <h3>
            Transparent protocol mechanics
          </h3>

          <p>
            ETH serves strictly as deposited collateral (cannot be borrowed), while USDC
            is exclusively the borrowed/repayable asset (supplying USDC for deposit yield
            is not supported in the deployed contract). All rates and user metrics come live from Sepolia.
          </p>
        </div>

      </section>

    </div>
  )
}

export default Markets
