import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  BrowserProvider,
  MaxUint256,
  formatEther,
  formatUnits,
} from 'ethers'

import { useWallet } from '../context/WalletContext'
import { getLendingPool } from '../utils/contracts'

const SEPOLIA_CHAIN_ID = 11155111n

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

function formatUsdSigned(value) {
  if (value < 0) {
    return `-$${Math.abs(value).toFixed(2)}`
  }

  return `$${value.toFixed(2)}`
}

function Portfolio() {
  const navigate = useNavigate()
  const {
    walletAddress,
    walletError,
    isSepolia,
    connectWallet,
  } = useWallet()

  const [ethBalance, setEthBalance] = useState('0')
  const [supplied, setSupplied] = useState('0')
  const [principalBorrowed, setPrincipalBorrowed] = useState('0')
  const [borrowed, setBorrowed] = useState('0')
  const [accruedInterest, setAccruedInterest] = useState('0')
  const [collateralValue, setCollateralValue] = useState('0')
  const [maxBorrow, setMaxBorrow] = useState('0')
  const [availableBorrow, setAvailableBorrow] = useState('0')
  const [maxLtv, setMaxLtv] = useState(70)
  const [interestRate, setInterestRate] = useState(10)
  const [healthFactor, setHealthFactor] = useState(null)
  const [hasPosition, setHasPosition] = useState(false)

  const [portfolioError, setPortfolioError] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)

  const requestIdRef = useRef(0)

  const resetPositionState = useCallback(() => {
    setEthBalance('0')
    setSupplied('0')
    setPrincipalBorrowed('0')
    setBorrowed('0')
    setAccruedInterest('0')
    setCollateralValue('0')
    setMaxBorrow('0')
    setAvailableBorrow('0')
    setHealthFactor(null)
    setHasPosition(false)
  }, [])

  const loadPortfolio = useCallback(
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
        setPortfolioError('')
        return
      }

      const lendingPool = getLendingPool(provider)

      const [
        balanceWei,
        loan,
        currentDebtWei,
        collateralValueWei,
        maxBorrowWei,
        rawHealthFactor,
        rawMaxLtv,
        rawInterestRate,
      ] = await Promise.all([
        provider.getBalance(address),
        lendingPool.loans(address),
        lendingPool.getCurrentDebt(address),
        lendingPool.getCollateralValue(address),
        lendingPool.getMaxBorrowAmount(address),
        lendingPool.getHealthFactor(address),
        lendingPool.MAX_LTV(),
        lendingPool.INTEREST_RATE(),
      ])

      if (!isCurrent()) return

      // LendingPool.sol units:
      // - ETH wallet balance & deposited collateral: 18 decimals
      // - Principal, accrued interest, current debt & max borrow: 6 decimals (USDC)
      // - Collateral USD value & Health Factor: 18 decimals
      // - MAX_LTV (70), INTEREST_RATE (10): whole percentages
      const collateralWei = loan.collateralAmount ?? loan[0] ?? 0n
      const principalWei = loan.borrowedAmount ?? loan[1] ?? 0n
      const active = Boolean(loan.active ?? loan[3] ?? false)

      const interestWei =
        currentDebtWei > principalWei ? currentDebtWei - principalWei : 0n

      const availableBorrowWei =
        maxBorrowWei > currentDebtWei
          ? maxBorrowWei - currentDebtWei
          : 0n

      const suppliedETH = formatEther(collateralWei)
      const principalUSDC = formatUnits(principalWei, 6)
      const currentDebtUSDC = formatUnits(currentDebtWei, 6)
      const interestUSDC = formatUnits(interestWei, 6)
      const collateralUSD = formatUnits(collateralValueWei, 18)
      const maxBorrowUSDC = formatUnits(maxBorrowWei, 6)
      const availableBorrowUSDC = formatUnits(availableBorrowWei, 6)
      const parsedHealthFactor =
        rawHealthFactor === MaxUint256 || rawHealthFactor >= MaxUint256
          ? null
          : Number(formatUnits(rawHealthFactor, 18))

      setEthBalance(formatEther(balanceWei))
      setSupplied(suppliedETH)
      setPrincipalBorrowed(principalUSDC)
      setBorrowed(currentDebtUSDC)
      setAccruedInterest(interestUSDC)
      setCollateralValue(collateralUSD)
      setMaxBorrow(maxBorrowUSDC)
      setAvailableBorrow(availableBorrowUSDC)
      setMaxLtv(Number(rawMaxLtv) || 70)
      setInterestRate(Number(rawInterestRate) || 10)
      setHealthFactor(parsedHealthFactor)
      setHasPosition(
        active || collateralWei > 0n || currentDebtWei > 0n
      )
      setPortfolioError('')
    },
    [resetPositionState]
  )

  useEffect(() => {
    const requestId = ++requestIdRef.current

    if (!walletAddress || !isSepolia) {
      resetPositionState()
      setPortfolioError('')
      setIsLoading(false)
      return () => {
        requestIdRef.current += 1
      }
    }

    const fetchData = async () => {
      try {
        setIsLoading(true)
        setPortfolioError('')
        await loadPortfolio(walletAddress, requestId)
      } catch (error) {
        console.error('Failed to load portfolio:', error)

        if (requestId === requestIdRef.current) {
          resetPositionState()
          setPortfolioError(
            error?.shortMessage ||
              error?.reason ||
              error?.message ||
              'Failed to load portfolio data from Sepolia.'
          )
        }
      } finally {
        if (requestId === requestIdRef.current) {
          setIsLoading(false)
        }
      }
    }

    fetchData()

    return () => {
      requestIdRef.current += 1
    }
  }, [
    walletAddress,
    isSepolia,
    refreshTick,
    loadPortfolio,
    resetPositionState,
  ])

  const showLiveData = Boolean(
    walletAddress && isSepolia && !portfolioError
  )

  const walletEthNumber = Number(ethBalance) || 0
  const suppliedNumber = Number(supplied) || 0
  const principalNumber = Number(principalBorrowed) || 0
  const currentDebtNumber = Number(borrowed) || 0
  const accruedInterestNumber = Number(accruedInterest) || 0
  const collateralUSDNumber = Number(collateralValue) || 0
  const maxBorrowNumber = Number(maxBorrow) || 0
  const availableBorrowNumber = Number(availableBorrow) || 0

  const netPosition = collateralUSDNumber - currentDebtNumber

  const currentLtvPercent =
    collateralUSDNumber > 0
      ? (currentDebtNumber / collateralUSDNumber) * 100
      : 0

  const ltvUtilizationPercent =
    maxLtv > 0
      ? Math.min(100, Math.max(0, (currentLtvPercent / maxLtv) * 100))
      : 0

  const debtToCollateralPercent =
    collateralUSDNumber > 0
      ? Math.min(100, Math.max(0, (currentDebtNumber / collateralUSDNumber) * 100))
      : 0

  const totalUserEth = walletEthNumber + suppliedNumber
  const walletEthShare =
    totalUserEth > 0 ? (walletEthNumber / totalUserEth) * 100 : 0
  const collateralEthShare =
    totalUserEth > 0 ? (suppliedNumber / totalUserEth) * 100 : 0

  const hfMeta = getHealthFactorMeta(healthFactor)

  const healthBarPercent =
    !showLiveData || healthFactor === null
      ? 0
      : Math.min(100, Math.max(0, (healthFactor / 2) * 100))

  const canBorrow = showLiveData && !isLoading && availableBorrowNumber > 0
  const canRepay = showLiveData && !isLoading && currentDebtNumber > 0
  const canWithdraw = showLiveData && !isLoading && suppliedNumber > 0

  const handleConnectOrSwitch = async () => {
    try {
      await connectWallet()
    } catch (error) {
      console.error('Wallet action error:', error)
    }
  }

  return (
    <div className="portfolio-page">

      <div className="portfolio-header">

        <div>

          <p className="eyebrow">
            OVERVIEW
          </p>

          <h1>
            Portfolio
          </h1>

          <p className="subtitle">
            Track your wallet balance, deposited ETH collateral, accrued debt, LTV utilization, and protocol health.
          </p>

        </div>

        <div className="portfolio-header-actions">

          <div
            className={`portfolio-status ${
              !walletAddress
                ? 'portfolio-status--disconnected'
                : !isSepolia
                  ? 'portfolio-status--wrong'
                  : 'portfolio-status--connected'
            }`}
          >

            <span
              className={`network-dot ${
                !walletAddress
                  ? 'portfolio-dot--neutral'
                  : !isSepolia
                    ? 'wrong'
                    : ''
              }`}
            ></span>

            <span>
              {!walletAddress
                ? 'Wallet Not Connected'
                : !isSepolia
                  ? `Wrong Network · ${walletAddress.slice(0, 6)}...${walletAddress.slice(-4)}`
                  : `Sepolia · ${walletAddress.slice(0, 6)}...${walletAddress.slice(-4)}`}
            </span>

          </div>

          {!walletAddress && (
            <button
              type="button"
              className="wallet-btn"
              onClick={handleConnectOrSwitch}
            >
              Connect Wallet
            </button>
          )}

          {walletAddress && !isSepolia && (
            <button
              type="button"
              className="wallet-btn"
              onClick={handleConnectOrSwitch}
            >
              Switch to Sepolia
            </button>
          )}

          {walletAddress && isSepolia && (
            <button
              type="button"
              className="secondary-btn portfolio-refresh-btn"
              onClick={() => setRefreshTick((prev) => prev + 1)}
              disabled={isLoading}
            >
              {isLoading ? 'Refreshing...' : 'Refresh'}
            </button>
          )}

        </div>

      </div>


      {walletError && (
        <p className="wallet-error">
          {walletError}
        </p>
      )}


      {isLoading && walletAddress && isSepolia && (
        <div className="portfolio-feedback portfolio-feedback--loading">
          Loading live portfolio data from Sepolia...
        </div>
      )}


      {portfolioError && (
        <div className="portfolio-feedback portfolio-feedback--error">
          <span>{portfolioError}</span>
          <button
            type="button"
            className="secondary-btn"
            onClick={() => setRefreshTick((prev) => prev + 1)}
            disabled={isLoading}
          >
            Retry
          </button>
        </div>
      )}


      {/* TOP SUMMARY CARDS */}
      <section className="portfolio-summary">

        <div className="portfolio-summary-card">

          <span>
            Wallet ETH Balance
          </span>

          <strong>
            {isLoading && walletAddress && isSepolia
              ? 'Loading...'
              : showLiveData
                ? `${walletEthNumber.toFixed(6)} ETH`
                : '-- ETH'}
          </strong>

          <small>
            Spendable ETH in wallet (separate from collateral)
          </small>

        </div>


        <div className="portfolio-summary-card">

          <span>
            Total Collateral
          </span>

          <strong>
            {isLoading && walletAddress && isSepolia
              ? 'Loading...'
              : showLiveData
                ? `$${collateralUSDNumber.toFixed(2)}`
                : '--'}
          </strong>

          <small>
            {showLiveData && !isLoading
              ? `${suppliedNumber.toFixed(6)} ETH deposited`
              : 'USD value of deposited ETH'}
          </small>

        </div>


        <div className="portfolio-summary-card">

          <span>
            Outstanding Debt
          </span>

          <strong>
            {isLoading && walletAddress && isSepolia
              ? 'Loading...'
              : showLiveData
                ? `${currentDebtNumber.toFixed(4)} USDC`
                : '-- USDC'}
          </strong>

          <small>
            {showLiveData && !isLoading
              ? `Available Borrow: ${availableBorrowNumber.toFixed(2)} USDC`
              : 'Current debt including interest'}
          </small>

        </div>


        <div className="portfolio-summary-card">

          <span>
            Health Factor
          </span>

          <div className="portfolio-hf-row">
            <strong>
              {!showLiveData
                ? '--'
                : isLoading
                  ? 'Loading...'
                  : healthFactor === null
                    ? 'No Debt'
                    : healthFactor.toFixed(2)}
            </strong>

            {showLiveData && !isLoading && (
              <span
                className={`portfolio-hf-badge portfolio-hf-badge--${hfMeta.tone}`}
              >
                {hfMeta.label}
              </span>
            )}
          </div>

          <small>
            {!walletAddress
              ? 'Connect wallet to view health'
              : !isSepolia
                ? 'Switch to Sepolia to view'
                : portfolioError
                  ? 'Unavailable due to RPC error'
                  : isLoading
                    ? 'Fetching protocol health...'
                    : hfMeta.note}
          </small>

        </div>

      </section>


      {/* ASSET POSITIONS & VISUALIZATIONS */}
      <section className="portfolio-panel">

        <div className="portfolio-panel-header">

          <div>

            <p className="risk-card-label">
              YOUR POSITIONS
            </p>

            <h2>
              Asset Positions
            </h2>

          </div>

          <span
            className={`portfolio-live-badge ${
              showLiveData && hasPosition
                ? `portfolio-live-badge--${hfMeta.tone}`
                : ''
            }`}
          >
            {!walletAddress
              ? 'DISCONNECTED'
              : !isSepolia
                ? 'WRONG NETWORK'
                : isLoading
                  ? 'LOADING'
                  : portfolioError
                    ? 'ERROR'
                    : hasPosition
                      ? currentDebtNumber > 0
                        ? 'ACTIVE POSITION'
                        : 'COLLATERAL ONLY'
                      : 'NO POSITION'}
          </span>

        </div>


        {!walletAddress && (
          <div className="portfolio-empty">

            <div className="portfolio-empty-icon">
              ◉
            </div>

            <h3>
              Connect your wallet
            </h3>

            <p>
              Connect MetaMask on the Sepolia network to view your ETH collateral, borrowed USDC, accrued interest, LTV utilization, and health factor.
            </p>

            <div className="portfolio-empty-actions">
              <button
                type="button"
                className="wallet-btn"
                onClick={handleConnectOrSwitch}
              >
                Connect Wallet
              </button>

              <button
                type="button"
                className="secondary-btn"
                onClick={() => navigate('/dashboard')}
              >
                Dashboard
              </button>
            </div>

          </div>
        )}


        {walletAddress && !isSepolia && (
          <div className="portfolio-empty">

            <div className="portfolio-empty-icon">
              !
            </div>

            <h3>
              Wrong network detected
            </h3>

            <p>
              Your wallet is connected to another network. Switch MetaMask to Ethereum Sepolia to inspect your live lending portfolio.
            </p>

            <div className="portfolio-empty-actions">
              <button
                type="button"
                className="wallet-btn"
                onClick={handleConnectOrSwitch}
              >
                Switch to Sepolia
              </button>

              <button
                type="button"
                className="secondary-btn"
                onClick={() => navigate('/dashboard')}
              >
                Dashboard
              </button>
            </div>

          </div>
        )}


        {walletAddress && isSepolia && isLoading && (
          <div className="portfolio-empty">

            <div className="portfolio-empty-icon">
              ↻
            </div>

            <h3>
              Loading portfolio position...
            </h3>

            <p>
              Reading your wallet balance, collateral value, current debt, accrued interest, LTV, borrowing capacity, and health factor from Sepolia.
            </p>

          </div>
        )}


        {walletAddress && isSepolia && !isLoading && portfolioError && (
          <div className="portfolio-empty">

            <div className="portfolio-empty-icon">
              !
            </div>

            <h3>
              Unable to load portfolio
            </h3>

            <p>
              {portfolioError}
            </p>

            <div className="portfolio-empty-actions">
              <button
                type="button"
                className="wallet-btn"
                onClick={() => setRefreshTick((prev) => prev + 1)}
              >
                Retry
              </button>

              <button
                type="button"
                className="secondary-btn"
                onClick={() => navigate('/dashboard')}
              >
                Dashboard
              </button>
            </div>

          </div>
        )}


        {showLiveData && !isLoading && !hasPosition && (
          <div className="portfolio-empty">

            <div className="portfolio-empty-icon">
              ◉
            </div>

            <h3>
              No active lending position
            </h3>

            <p>
              You hold {walletEthNumber.toFixed(6)} ETH in your Sepolia wallet, with no deposited ETH collateral or outstanding USDC debt in LendingPool.
            </p>

            <div className="portfolio-empty-actions">
              <button
                type="button"
                className="wallet-btn"
                onClick={() => navigate('/lend')}
              >
                Supply ETH
              </button>

              <button
                type="button"
                className="secondary-btn"
                onClick={() => navigate('/transactions')}
              >
                Transaction History
              </button>

              <button
                type="button"
                className="secondary-btn"
                onClick={() => navigate('/dashboard')}
              >
                Dashboard
              </button>
            </div>

          </div>
        )}


        {showLiveData && !isLoading && hasPosition && (
          <>
            <div className="portfolio-asset">

              <div className="portfolio-asset-info">

                <div className="portfolio-eth-icon">
                  Ξ
                </div>

                <div>

                  <h3>
                    Ethereum Collateral &amp; USDC Debt Position
                  </h3>

                  <span>
                    Sepolia LendingPool · {currentDebtNumber > 0 ? hfMeta.label : 'No Active Debt'} · {interestRate}% APR · {maxLtv}% Max LTV
                  </span>

                </div>

              </div>


              <div className="portfolio-asset-stats">

                <div className="portfolio-stat">
                  <span>SUPPLIED ETH COLLATERAL</span>
                  <strong>{`${suppliedNumber.toFixed(6)} ETH`}</strong>
                </div>

                <div className="portfolio-stat">
                  <span>COLLATERAL VALUE (USD)</span>
                  <strong>{`$${collateralUSDNumber.toFixed(2)}`}</strong>
                </div>

                <div className="portfolio-stat">
                  <span>PRINCIPAL BORROWED</span>
                  <strong>{`${principalNumber.toFixed(4)} USDC`}</strong>
                </div>

                <div className="portfolio-stat">
                  <span>OUTSTANDING DEBT</span>
                  <strong>{`${currentDebtNumber.toFixed(4)} USDC`}</strong>
                </div>

                <div className="portfolio-stat">
                  <span>ACCRUED INTEREST</span>
                  <strong>{`${accruedInterestNumber.toFixed(6)} USDC`}</strong>
                </div>

                <div className="portfolio-stat">
                  <span>AVAILABLE BORROW CAPACITY</span>
                  <strong>{`${availableBorrowNumber.toFixed(2)} USDC`}</strong>
                </div>

                <div className="portfolio-stat">
                  <span>CURRENT LTV / MAX LTV</span>
                  <strong>{`${currentLtvPercent.toFixed(2)}% / ${maxLtv}%`}</strong>
                </div>

                <div className="portfolio-stat">
                  <span>INTEREST RATE</span>
                  <strong>{`${interestRate}% APR`}</strong>
                </div>

                <div className="portfolio-stat">
                  <span>NET POSITION</span>
                  <strong>{formatUsdSigned(netPosition)}</strong>
                </div>

              </div>

            </div>


            {/* PORTFOLIO VISUALIZATIONS */}
            <div className="portfolio-visuals">

              <div className="portfolio-visual-item">
                <div className="portfolio-visual-header">
                  <span>LTV Utilization ({currentLtvPercent.toFixed(2)}% of {maxLtv}% Max)</span>
                  <strong>{ltvUtilizationPercent.toFixed(1)}% Used</strong>
                </div>

                <div className="portfolio-bar-track">
                  <div
                    className={`portfolio-bar-fill ${
                      ltvUtilizationPercent >= 90
                        ? 'portfolio-bar-fill--danger'
                        : ltvUtilizationPercent >= 70
                          ? 'portfolio-bar-fill--warning'
                          : 'portfolio-bar-fill--safe'
                    }`}
                    style={{ width: `${ltvUtilizationPercent}%` }}
                  />
                </div>

                <small>
                  Max borrow capacity: {maxBorrowNumber.toFixed(2)} USDC · Available: {availableBorrowNumber.toFixed(2)} USDC
                </small>
              </div>


              <div className="portfolio-visual-item">
                <div className="portfolio-visual-header">
                  <span>Collateral vs. Debt Coverage</span>
                  <strong>{debtToCollateralPercent.toFixed(2)}% Debt Ratio</strong>
                </div>

                <div className="portfolio-bar-track">
                  <div
                    className="portfolio-bar-threshold"
                    style={{ left: `${maxLtv}%` }}
                    title={`${maxLtv}% LTV Cap`}
                  />
                  <div
                    className={`portfolio-bar-fill portfolio-bar-fill--${hfMeta.tone}`}
                    style={{ width: `${debtToCollateralPercent}%` }}
                  />
                </div>

                <small>
                  Collateral ${collateralUSDNumber.toFixed(2)} vs. Debt {currentDebtNumber.toFixed(4)} USDC (Liquidation below HF 1.0)
                </small>
              </div>


              <div className="portfolio-visual-item">
                <div className="portfolio-visual-header">
                  <span>Health Factor Gauge</span>
                  <strong>{healthFactor === null ? 'No Debt' : `${healthFactor.toFixed(2)} (${hfMeta.label})`}</strong>
                </div>

                <div className="portfolio-bar-track">
                  <div
                    className={`portfolio-bar-fill portfolio-bar-fill--${hfMeta.tone}`}
                    style={{ width: `${healthBarPercent}%` }}
                  />
                </div>

                <small>
                  {hfMeta.note}
                </small>
              </div>


              {totalUserEth > 0 && (
                <div className="portfolio-visual-item">
                  <div className="portfolio-visual-header">
                    <span>ETH Allocation (Wallet vs. Deposited Collateral)</span>
                    <strong>
                      {walletEthShare.toFixed(1)}% Wallet · {collateralEthShare.toFixed(1)}% Collateral
                    </strong>
                  </div>

                  <div className="portfolio-bar-track portfolio-allocation-track">
                    <div
                      className="portfolio-allocation-wallet"
                      style={{ width: `${walletEthShare}%` }}
                    />
                    <div
                      className="portfolio-allocation-collateral"
                      style={{ width: `${collateralEthShare}%` }}
                    />
                  </div>

                  <small>
                    Wallet: {walletEthNumber.toFixed(6)} ETH · Protocol Collateral: {suppliedNumber.toFixed(6)} ETH
                  </small>
                </div>
              )}

            </div>


            {/* QUICK ACTIONS */}
            <div className="portfolio-actions-bar">

              <div className="portfolio-actions-meta">
                <strong>Portfolio Actions</strong>
                <span>
                  {currentDebtNumber > 0
                    ? `Health Factor ${healthFactor.toFixed(2)} · Available borrow ${availableBorrowNumber.toFixed(2)} USDC`
                    : `No outstanding debt · Available borrow ${availableBorrowNumber.toFixed(2)} USDC`}
                </span>
              </div>

              <div className="portfolio-actions-buttons">

                <button
                  type="button"
                  className="wallet-btn"
                  onClick={() => navigate('/lend')}
                >
                  Supply ETH
                </button>

                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => navigate('/lend')}
                  disabled={!canWithdraw}
                  title={
                    canWithdraw
                      ? 'Withdraw ETH collateral on the Lend page'
                      : 'No supplied collateral to withdraw'
                  }
                >
                  Withdraw ETH
                </button>

                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => navigate('/borrow')}
                  disabled={!canBorrow}
                  title={
                    canBorrow
                      ? 'Borrow USDC against your ETH collateral'
                      : 'No remaining borrow capacity available'
                  }
                >
                  Borrow USDC
                </button>

                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => navigate('/repay')}
                  disabled={!canRepay}
                  title={
                    canRepay
                      ? 'Repay your outstanding USDC debt'
                      : 'No outstanding USDC debt to repay'
                  }
                >
                  Repay USDC
                </button>

                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => navigate('/risk-analysis')}
                >
                  Risk Analysis
                </button>

                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => navigate('/transactions')}
                >
                  Transaction History
                </button>

              </div>

            </div>
          </>
        )}

      </section>


      <section className="portfolio-health">

        <div className="portfolio-health-icon">
          +
        </div>

        <div>

          <p className="risk-card-label">
            PORTFOLIO HEALTH
          </p>

          <h3>
            Monitor your borrowing position
          </h3>

          <p>
            Your health factor compares your maximum borrowing capacity ({maxLtv}% LTV)
            against current debt ({interestRate}% APR). A health factor below 1.0 means
            the position is eligible for liquidation under LendingPool smart-contract rules.
          </p>

        </div>

      </section>

    </div>
  )
}

export default Portfolio
