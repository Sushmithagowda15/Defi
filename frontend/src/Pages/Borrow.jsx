import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  BrowserProvider,
  Contract,
  MaxUint256,
  formatEther,
  formatUnits,
  parseUnits,
} from 'ethers'

import { useWallet } from '../context/WalletContext'
import { usePin } from '../context/PinContext'

import {
  LENDING_POOL_ADDRESS,
  LENDING_POOL_ABI,
} from '../utils/contracts'
import TransactionPinModal from '../Components/TransactionPinModal'

const SEPOLIA_CHAIN_ID = 11155111n

function getHealthFactorMeta(healthFactor) {
  if (healthFactor === null) {
    return {
      label: 'No Debt',
      tone: 'neutral',
      note: 'No active debt · Safe until borrowing',
    }
  }

  if (healthFactor > 2.0) {
    return {
      label: 'Very Healthy',
      tone: 'safe',
      note: 'Very Healthy · Liquidates below 1.0',
    }
  }

  if (healthFactor >= 1.5) {
    return {
      label: 'Healthy',
      tone: 'safe',
      note: 'Healthy · Liquidates below 1.0',
    }
  }

  if (healthFactor > 1.0) {
    return {
      label: 'At Risk',
      tone: 'warning',
      note: 'At Risk · Liquidates below 1.0',
    }
  }

  return {
    label: 'Liquidation Risk',
    tone: 'danger',
    note: 'Eligible for liquidation (HF < 1.0)',
  }
}

function tryParseUsdc(value) {
  const trimmed = String(value || '').trim()
  if (!trimmed || !/^\d+(\.\d+)?$/.test(trimmed)) {
    return null
  }
  if (trimmed.includes('.')) {
    const [, decimals = ''] = trimmed.split('.')
    if (decimals.length > 6) {
      return null
    }
  }
  try {
    return parseUnits(trimmed, 6)
  } catch {
    return null
  }
}

function Borrow() {
  const navigate = useNavigate()

  // =========================================================
  // WALLET & PIN
  // =========================================================

  const {
    walletAddress,
    walletError,
    isSepolia,
    connectWallet,
  } = useWallet()
  const { hasPin, openPinSetup } = usePin()
  const [pinModalOpen, setPinModalOpen] = useState(false)

  // =========================================================
  // BORROW POSITION
  // =========================================================

  const [collateralWei, setCollateralWei] = useState(0n)
  const [collateral, setCollateral] = useState('0')
  const [collateralUsd, setCollateralUsd] = useState('0')
  const [principalBorrowed, setPrincipalBorrowed] = useState('0')
  const [borrowed, setBorrowed] = useState('0')
  const [totalMaxBorrow, setTotalMaxBorrow] = useState('0')
  const [availableBorrowWei, setAvailableBorrowWei] = useState(0n)
  const [healthFactor, setHealthFactor] = useState(null)
  const [interestRate, setInterestRate] = useState('')
  const [maxLTV, setMaxLTV] = useState('')
  const [active, setActive] = useState(false)

  // =========================================================
  // INPUT & UI STATE
  // =========================================================

  const [borrowAmount, setBorrowAmount] = useState('')
  const [loadError, setLoadError] = useState('')
  const [formError, setFormError] = useState('')
  const [statusMessage, setStatusMessage] = useState('')
  const [isLoadingPosition, setIsLoadingPosition] = useState(false)
  const [isBorrowing, setIsBorrowing] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)

  const requestIdRef = useRef(0)

  const resetPositionState = useCallback(() => {
    setCollateralWei(0n)
    setCollateral('0')
    setCollateralUsd('0')
    setPrincipalBorrowed('0')
    setBorrowed('0')
    setTotalMaxBorrow('0')
    setAvailableBorrowWei(0n)
    setHealthFactor(null)
    setInterestRate('')
    setMaxLTV('')
    setActive(false)
  }, [])

  // =========================================================
  // LOAD BORROW POSITION
  // =========================================================

  const loadBorrowPosition = useCallback(
    async (address, requestId) => {
      const isCurrent = () =>
        requestId === undefined || requestId === requestIdRef.current

      if (!window.ethereum || !address) {
        return
      }

      const provider = new BrowserProvider(window.ethereum)
      const network = await provider.getNetwork()

      if (!isCurrent()) return

      if (network.chainId !== SEPOLIA_CHAIN_ID) {
        resetPositionState()
        setLoadError('')
        return
      }

      const lendingPool = new Contract(
        LENDING_POOL_ADDRESS,
        LENDING_POOL_ABI,
        provider
      )

      const [
        loan,
        collateralValueWei,
        currentDebtWei,
        maxBorrowCapWei,
        rawHealthFactor,
        rawRate,
        rawLtv,
      ] = await Promise.all([
        lendingPool.loans(address),
        lendingPool.getCollateralValue(address),
        lendingPool.getCurrentDebt(address),
        lendingPool.getMaxBorrowAmount(address),
        lendingPool.getHealthFactor(address),
        lendingPool.INTEREST_RATE(),
        lendingPool.MAX_LTV(),
      ])

      if (!isCurrent()) return

      // LendingPool.sol units:
      // - collateralAmount & getCollateralValue & getHealthFactor: 18 decimals
      // - borrowedAmount, getCurrentDebt, getMaxBorrowAmount: 6 decimals (USDC)
      // - INTEREST_RATE (10 = 10%), MAX_LTV (70 = 70%): whole percentages
      const loanCollateralWei = loan.collateralAmount ?? loan[0] ?? 0n
      const loanPrincipalWei = loan.borrowedAmount ?? loan[1] ?? 0n
      const isLoanActive = Boolean(loan.active ?? loan[3] ?? false)

      const remainingBorrowWei =
        maxBorrowCapWei > currentDebtWei
          ? maxBorrowCapWei - currentDebtWei
          : 0n

      const parsedHealthFactor =
        rawHealthFactor === MaxUint256 || rawHealthFactor >= MaxUint256
          ? null
          : Number(formatUnits(rawHealthFactor, 18))

      setCollateralWei(loanCollateralWei)
      setCollateral(formatEther(loanCollateralWei))
      setCollateralUsd(formatUnits(collateralValueWei, 18))
      setPrincipalBorrowed(formatUnits(loanPrincipalWei, 6))
      setBorrowed(formatUnits(currentDebtWei, 6))
      setTotalMaxBorrow(formatUnits(maxBorrowCapWei, 6))
      setAvailableBorrowWei(remainingBorrowWei)
      setHealthFactor(parsedHealthFactor)
      setInterestRate(Number(rawRate).toString())
      setMaxLTV(Number(rawLtv).toString())
      setActive(isLoanActive || currentDebtWei > 0n)
      setLoadError('')
    },
    [resetPositionState]
  )

  useEffect(() => {
    const requestId = ++requestIdRef.current

    if (!walletAddress || !isSepolia) {
      resetPositionState()
      setBorrowAmount('')
      setPinModalOpen(false)
      setLoadError('')
      setFormError('')
      setStatusMessage('')
      setIsLoadingPosition(false)
      return () => {
        requestIdRef.current += 1
      }
    }

    setPinModalOpen(false)

    const fetchBorrowData = async () => {
      try {
        setIsLoadingPosition(true)
        setLoadError('')
        await loadBorrowPosition(walletAddress, requestId)
      } catch (error) {
        console.error('Failed to load borrow position:', error)

        if (requestId === requestIdRef.current) {
          resetPositionState()
          setLoadError(
            error?.shortMessage ||
              error?.reason ||
              error?.message ||
              'Failed to load borrowing data from Sepolia.'
          )
        }
      } finally {
        if (requestId === requestIdRef.current) {
          setIsLoadingPosition(false)
        }
      }
    }

    setBorrowAmount('')
    setFormError('')
    setStatusMessage('')
    fetchBorrowData()

    return () => {
      requestIdRef.current += 1
    }
  }, [
    walletAddress,
    isSepolia,
    refreshTick,
    loadBorrowPosition,
    resetPositionState,
  ])

  const showLiveData = Boolean(
    walletAddress && isSepolia && !loadError
  )

  // =========================================================
  // BORROW AMOUNT INPUT
  // =========================================================

  const handleBorrowAmountChange = (event) => {
    const value = event.target.value

    if (value === '') {
      setBorrowAmount('')
      setFormError('')
      setStatusMessage('')
      return
    }

    if (!/^\d*\.?\d*$/.test(value)) {
      return
    }

    if (value.includes('.')) {
      const decimalPart = value.split('.')[1]
      if (decimalPart.length > 6) {
        return
      }
    }

    setBorrowAmount(value)
    setFormError('')
    setStatusMessage('')

    const parsedAmountWei = tryParseUsdc(value)
    if (parsedAmountWei === null || parsedAmountWei <= 0n) {
      setFormError('Please enter a borrow amount greater than 0.')
      return
    }

    if (parsedAmountWei > availableBorrowWei) {
      setFormError(
        `Amount exceeds your available borrowing capacity of ${Number(
          formatUnits(availableBorrowWei, 6)
        ).toFixed(6)} USDC.`
      )
    }
  }

  // =========================================================
  // MAX BORROW
  // =========================================================

  const handleMaxBorrow = () => {
    setFormError('')
    setStatusMessage('')

    if (!walletAddress) {
      setFormError('Please connect your wallet first.')
      return
    }

    if (!isSepolia) {
      setFormError('Please switch MetaMask to Sepolia first.')
      return
    }

    if (collateralWei <= 0n) {
      setFormError('Deposit ETH collateral before borrowing USDC.')
      return
    }

    if (availableBorrowWei <= 0n) {
      setFormError('You currently have no available borrowing capacity.')
      return
    }

    setBorrowAmount(formatUnits(availableBorrowWei, 6))
  }

  // =========================================================
  // BORROW VALIDATION & PIN TRIGGER
  // =========================================================

  const handleBorrow = async () => {
    try {
      setFormError('')
      setStatusMessage('')

      if (!window.ethereum) {
        setFormError('MetaMask or another compatible wallet was not found.')
        return
      }

      if (!walletAddress) {
        setFormError('Please connect your wallet first.')
        return
      }

      if (!isSepolia) {
        setFormError('Please switch MetaMask to the Sepolia network before borrowing.')
        return
      }

      if (collateralWei <= 0n) {
        setFormError('Deposit ETH collateral first before borrowing USDC.')
        return
      }

      const parsedAmountWei = tryParseUsdc(borrowAmount)
      if (parsedAmountWei === null || parsedAmountWei <= 0n) {
        setFormError('Please enter a valid USDC borrow amount greater than 0.')
        return
      }

      if (parsedAmountWei > availableBorrowWei) {
        setFormError(
          `Borrow amount exceeds your available borrowing capacity of ${Number(
            formatUnits(availableBorrowWei, 6)
          ).toFixed(6)} USDC.`
        )
        return
      }

      // If user has no PIN yet, prompt initial setup
      if (hasPin === false) {
        openPinSetup()
        return
      }

      // Open PIN verification modal
      setPinModalOpen(true)
    } catch (error) {
      console.error('Validation error before borrow:', error)
      setFormError('Failed to initiate borrow transaction.')
    }
  }

  const executeBorrow = async () => {
    try {
      setIsBorrowing(true)
      setFormError('')
      setStatusMessage('Connecting to your wallet...')

      if (!window.ethereum) {
        throw new Error(
          'MetaMask or another compatible wallet was not found.'
        )
      }

      const provider = new BrowserProvider(window.ethereum)
      const network = await provider.getNetwork()

      if (network.chainId !== SEPOLIA_CHAIN_ID) {
        throw new Error(
          'Please switch MetaMask to the Sepolia network.'
        )
      }

      const deployedCode = await provider.getCode(LENDING_POOL_ADDRESS)
      if (deployedCode === '0x') {
        throw new Error(
          'No contract is deployed at the configured LendingPool address on Sepolia.'
        )
      }

      const signer = await provider.getSigner()
      const signerAddress = await signer.getAddress()

      if (signerAddress.toLowerCase() !== walletAddress.toLowerCase()) {
        throw new Error(
          'Wallet account changed. Please try the borrow transaction again.'
        )
      }

      const lendingPool = new Contract(
        LENDING_POOL_ADDRESS,
        LENDING_POOL_ABI,
        signer
      )

      const amountInUSDC = parseUnits(borrowAmount.trim(), 6)

      setStatusMessage('Checking borrowing conditions...')
      await lendingPool.borrow.staticCall(amountInUSDC)

      setStatusMessage('Confirm the borrowing transaction in your wallet...')
      const transaction = await lendingPool.borrow(amountInUSDC)

      setStatusMessage(
        'Borrow transaction submitted. Waiting for blockchain confirmation...'
      )
      await transaction.wait()

      setBorrowAmount('')
      setStatusMessage('Borrow successful! Your USDC has been borrowed.')

      await loadBorrowPosition(walletAddress, requestIdRef.current)
    } catch (error) {
      console.error('Borrow transaction failed:', error)
      setStatusMessage('')

      if (
        error?.code === 'ACTION_REJECTED' ||
        error?.code === 4001
      ) {
        setFormError('Transaction was rejected in your wallet.')
      } else {
        setFormError(
          error?.reason ||
            error?.shortMessage ||
            error?.message ||
            'Borrow transaction failed.'
        )
      }
    } finally {
      setIsBorrowing(false)
    }
  }

  // =========================================================
  // DISPLAY VALUES & PROJECTION
  // =========================================================

  const collateralValue = Number(collateral) || 0
  const collateralUsdValue = Number(collateralUsd) || 0
  const principalBorrowedValue = Number(principalBorrowed) || 0
  const borrowedValue = Number(borrowed) || 0
  const totalMaxBorrowValue = Number(totalMaxBorrow) || 0
  const availableBorrowValue =
    Number(formatUnits(availableBorrowWei, 6)) || 0

  const currentLtvPercent =
    collateralUsdValue > 0
      ? (borrowedValue / collateralUsdValue) * 100
      : 0

  const hfMeta = getHealthFactorMeta(healthFactor)

  const healthPercentage =
    !showLiveData || healthFactor === null
      ? 0
      : !Number.isFinite(healthFactor)
        ? 100
        : Math.min(100, Math.max(0, (healthFactor / 2) * 100))

  const displayedHealthFactor = !showLiveData
    ? '--'
    : isLoadingPosition
      ? 'Loading...'
      : healthFactor === null
        ? 'No Debt'
        : healthFactor.toFixed(2)

  const enteredBorrowNumber = Number(borrowAmount)
  const hasValidPreviewInput =
    showLiveData &&
    !isLoadingPosition &&
    collateralValue > 0 &&
    borrowAmount !== '' &&
    Number.isFinite(enteredBorrowNumber) &&
    enteredBorrowNumber > 0

  const projectedDebt = hasValidPreviewInput
    ? borrowedValue + enteredBorrowNumber
    : null

  const projectedLtvPercent =
    projectedDebt !== null && collateralUsdValue > 0
      ? (projectedDebt / collateralUsdValue) * 100
      : null

  const projectedHealthFactor =
    projectedDebt !== null && projectedDebt > 0 && totalMaxBorrowValue > 0
      ? totalMaxBorrowValue / projectedDebt
      : null

  const projectedHfMeta =
    projectedHealthFactor !== null
      ? getHealthFactorMeta(projectedHealthFactor)
      : null

  const handleWalletAction = async () => {
    try {
      await connectWallet()
    } catch (error) {
      console.error('Wallet connection error:', error)
    }
  }

  return (
    <div className="borrow-page">

      {/* =====================================================
          PAGE HEADER
      ===================================================== */}

      <div className="page-header borrow-page-header">

        <div>
          <p className="eyebrow">
            LENDING
          </p>

          <h1>
            Borrow
          </h1>

          <p className="subtitle">
            Borrow USDC using your deposited ETH collateral.
          </p>
        </div>

        <div className="borrow-header-actions">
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
              disabled={isLoadingPosition || isBorrowing}
            >
              {isLoadingPosition ? 'Refreshing...' : 'Refresh'}
            </button>
          )}
        </div>

      </div>


      {loadError && (
        <div className="borrow-feedback-banner borrow-feedback-banner--error">
          <span>{loadError}</span>
          <button
            type="button"
            className="secondary-btn"
            onClick={() => setRefreshTick((prev) => prev + 1)}
            disabled={isLoadingPosition}
          >
            Retry
          </button>
        </div>
      )}


      {/* =====================================================
          MAIN BORROW LAYOUT
      ===================================================== */}

      <div className="borrow-layout">

        {/* ===================================================
            LEFT SIDE
        =================================================== */}

        <div className="borrow-panel">

          <div className="borrow-panel-header">

            <div>

              <p className="panel-eyebrow">
                BORROW ASSET
              </p>

              <h2>
                Borrow Against ETH
              </h2>

              <p>
                Use your ETH collateral to borrow USDC from the lending pool.
              </p>

            </div>

            <div className="borrow-asset-icon">
              $
            </div>

          </div>


          {/* COLLATERAL */}

          <div className="collateral-box">

            <div className="collateral-header">

              <span>
                Your ETH Collateral
              </span>

              <strong>
                {isLoadingPosition && walletAddress && isSepolia
                  ? 'Loading...'
                  : showLiveData
                    ? `${collateralValue.toFixed(6)} ETH`
                    : '-- ETH'}
              </strong>

            </div>

            <div className="collateral-bar">

              <div
                className="collateral-bar-fill"
                style={{
                  width:
                    showLiveData && collateralValue > 0
                      ? `${Math.min(100, Math.max(8, currentLtvPercent))}%`
                      : '0%',
                }}
              />

            </div>

            <div className="collateral-footer">

              <span>
                Collateral Value (USD)
              </span>

              <strong>
                {isLoadingPosition && walletAddress && isSepolia
                  ? 'Loading...'
                  : showLiveData
                    ? `$${collateralUsdValue.toFixed(2)}`
                    : '--'}
              </strong>

            </div>

          </div>


          {/* BORROW AMOUNT */}

          <div className="borrow-amount-section">

            <div className="borrow-label-row">

              <label htmlFor="borrow-usdc-input">
                Amount to Borrow
              </label>

              <span>
                Available:{' '}
                {isLoadingPosition && walletAddress && isSepolia
                  ? 'Loading...'
                  : showLiveData
                    ? `${availableBorrowValue.toFixed(6)} USDC`
                    : '-- USDC'}
              </span>

            </div>

            <div className="borrow-input">

              <input
                id="borrow-usdc-input"
                type="number"
                placeholder="0.00"
                min="0"
                step="0.000001"
                value={borrowAmount}
                onChange={handleBorrowAmountChange}
                disabled={
                  !showLiveData ||
                  isLoadingPosition ||
                  isBorrowing ||
                  availableBorrowWei <= 0n
                }
              />

              <div className="borrow-input-controls">
                <span className="borrow-token-pill">
                  <span>$</span>
                  USDC
                </span>

                <button
                  type="button"
                  className="borrow-asset-selector"
                  onClick={handleMaxBorrow}
                  disabled={
                    !showLiveData ||
                    isLoadingPosition ||
                    isBorrowing ||
                    availableBorrowWei <= 0n
                  }
                >
                  MAX
                </button>
              </div>

            </div>

            {projectedDebt !== null && (
              <div className="borrow-projection-note">
                <span>
                  After borrow: Debt {projectedDebt.toFixed(4)} USDC · LTV{' '}
                  {projectedLtvPercent !== null
                    ? `${projectedLtvPercent.toFixed(2)}%`
                    : '--'}
                </span>
                {projectedHealthFactor !== null && projectedHfMeta && (
                  <strong className={`borrow-hf-text--${projectedHfMeta.tone}`}>
                    Est. HF {projectedHealthFactor.toFixed(2)} ({projectedHfMeta.label})
                  </strong>
                )}
              </div>
            )}

          </div>


          {/* BORROW INFORMATION */}

          <div className="borrow-info-grid">

            <div className="borrow-info-card">

              <span>
                Borrow Interest
              </span>

              <strong>
                {showLiveData && interestRate
                  ? `${interestRate}%`
                  : '-- %'}
              </strong>

            </div>

            <div className="borrow-info-card">

              <span>
                Available to Borrow
              </span>

              <strong>
                {isLoadingPosition && walletAddress && isSepolia
                  ? 'Loading...'
                  : showLiveData
                    ? `${availableBorrowValue.toFixed(4)} USDC`
                    : '-- USDC'}
              </strong>

            </div>

            <div className="borrow-info-card">

              <span>
                Maximum LTV
              </span>

              <strong>
                {showLiveData && maxLTV
                  ? `${maxLTV}%`
                  : '-- %'}
              </strong>

            </div>

          </div>


          {/* HEALTH FACTOR */}

          <div className="health-factor-box">

            <div className="health-factor-icon">
              ♥
            </div>

            <div className="health-factor-content">

              <div className="health-factor-heading">

                <span>
                  Health Factor
                </span>

                <div className="borrow-hf-status">
                  <strong>
                    {displayedHealthFactor}
                  </strong>

                  {showLiveData && !isLoadingPosition && (
                    <span className={`borrow-hf-badge borrow-hf-badge--${hfMeta.tone}`}>
                      {hfMeta.label}
                    </span>
                  )}
                </div>

              </div>

              <div className="health-factor-bar">

                <div
                  className={`health-factor-fill borrow-hf-fill--${hfMeta.tone}`}
                  style={{
                    width: `${healthPercentage}%`,
                  }}
                />

              </div>

              <p>
                {!walletAddress
                  ? 'Connect your wallet to calculate your position health factor.'
                  : !isSepolia
                    ? 'Switch MetaMask to Sepolia to view protocol health.'
                    : loadError
                      ? 'Unavailable while position data cannot be read.'
                      : hfMeta.note}
              </p>

            </div>

          </div>


          {/* ACTION BUTTON */}

          <button
            type="button"
            className="borrow-submit-btn"
            onClick={handleBorrow}
            disabled={
              !showLiveData ||
              isLoadingPosition ||
              isBorrowing ||
              availableBorrowWei <= 0n
            }
          >
            {isBorrowing
              ? 'Borrowing...'
              : !walletAddress
                ? 'Connect Wallet to Borrow'
                : !isSepolia
                  ? 'Switch to Sepolia'
                  : isLoadingPosition
                    ? 'Loading Position...'
                    : collateralWei <= 0n
                      ? 'Deposit Collateral First'
                      : availableBorrowWei <= 0n
                        ? 'No Borrowing Capacity'
                        : 'Borrow USDC'}
          </button>


          {/* ERROR MESSAGE */}

          {(walletError || formError) && (
            <p className="wallet-error">
              {walletError || formError}
            </p>
          )}


          {/* STATUS MESSAGE */}

          {statusMessage && (
            <p className="transaction-note">
              {statusMessage}
            </p>
          )}


          {/* NOTE */}

          <p className="borrow-note">
            {!walletAddress
              ? 'Connect your wallet to check your collateral and borrowing capacity.'
              : !isSepolia
                ? 'Wrong network detected. Switch MetaMask to Sepolia to borrow USDC.'
                : collateralWei <= 0n
                  ? 'Supply ETH collateral on the Lend page before borrowing USDC.'
                  : 'Borrowing capacity, debt and health factor are read directly from the LendingPool smart contract.'}
          </p>

          {showLiveData && !isLoadingPosition && collateralWei <= 0n && (
            <div className="borrow-quick-link">
              <button
                type="button"
                className="secondary-btn"
                onClick={() => navigate('/lend')}
              >
                Go to Lend ETH
              </button>
            </div>
          )}

        </div>


        {/* ===================================================
            RIGHT SIDE
        =================================================== */}

        <div className="borrow-side">

          {/* CURRENT BORROW POSITION */}

          <div className="borrow-side-panel">

            <div className="side-panel-header">

              <div>

                <p className="panel-eyebrow">
                  YOUR POSITION
                </p>

                <h3>
                  Borrow Position
                </h3>

              </div>

              <span className="borrow-position-status">
                {!walletAddress
                  ? 'INACTIVE'
                  : !isSepolia
                    ? 'WRONG NETWORK'
                    : isLoadingPosition
                      ? 'LOADING'
                      : active
                        ? 'ACTIVE'
                        : collateralWei > 0n
                          ? 'COLLATERAL ONLY'
                          : 'INACTIVE'}
              </span>

            </div>

            <div className="borrow-position">

              <div className="borrow-position-row">

                <span>
                  Collateral
                </span>

                <strong>
                  {showLiveData
                    ? `${collateralValue.toFixed(6)} ETH ($${collateralUsdValue.toFixed(2)})`
                    : '-- ETH'}
                </strong>

              </div>

              <div className="borrow-position-row">

                <span>
                  Principal Borrowed
                </span>

                <strong>
                  {showLiveData
                    ? `${principalBorrowedValue.toFixed(4)} USDC`
                    : '-- USDC'}
                </strong>

              </div>

              <div className="borrow-position-row">

                <span>
                  Current Debt
                </span>

                <strong>
                  {showLiveData
                    ? `${borrowedValue.toFixed(4)} USDC`
                    : '-- USDC'}
                </strong>

              </div>

              <div className="borrow-position-row">

                <span>
                  Max Borrow Limit
                </span>

                <strong>
                  {showLiveData
                    ? `${totalMaxBorrowValue.toFixed(2)} USDC`
                    : '-- USDC'}
                </strong>

              </div>

              <div className="borrow-position-row">

                <span>
                  Current LTV
                </span>

                <strong>
                  {showLiveData
                    ? `${currentLtvPercent.toFixed(2)}% / ${maxLTV || '70'}%`
                    : '-- %'}
                </strong>

              </div>

              <div className="borrow-position-row">

                <span>
                  Borrow Interest
                </span>

                <strong>
                  {showLiveData && interestRate
                    ? `${interestRate}%`
                    : '-- %'}
                </strong>

              </div>

              <div className="borrow-position-row">

                <span>
                  Health Factor
                </span>

                <strong>
                  {displayedHealthFactor === 'No Debt' || displayedHealthFactor === '--' || displayedHealthFactor === 'Loading...'
                    ? displayedHealthFactor
                    : `${displayedHealthFactor} (${hfMeta.label})`}
                </strong>

              </div>

            </div>

            {showLiveData && borrowedValue > 0 && (
              <div className="borrow-side-actions">
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => navigate('/repay')}
                >
                  Repay Debt
                </button>

                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => navigate('/risk-analysis')}
                >
                  Risk Analysis
                </button>
              </div>
            )}

          </div>


          {/* BORROWING GUIDE */}

          <div className="borrow-side-panel">

            <div className="side-panel-header">

              <div>

                <p className="panel-eyebrow">
                  BORROWING GUIDE
                </p>

                <h3>
                  How Borrowing Works
                </h3>

              </div>

            </div>

            <div className="borrowing-steps">

              <div className="borrowing-step">

                <div className="borrow-step-number">
                  01
                </div>

                <div>

                  <strong>
                    Deposit Collateral
                  </strong>

                  <p>
                    Supply ETH to secure up to {maxLTV || '70'}% LTV borrowing capacity.
                  </p>

                </div>

              </div>

              <div className="borrowing-step">

                <div className="borrow-step-number">
                  02
                </div>

                <div>

                  <strong>
                    Verify PIN &amp; Borrow USDC
                  </strong>

                  <p>
                    Borrow USDC within your available collateral limit at {interestRate || '10'}% APR.
                  </p>

                </div>

              </div>

              <div className="borrowing-step">

                <div className="borrow-step-number">
                  03
                </div>

                <div>

                  <strong>
                    Monitor Health Factor
                  </strong>

                  <p>
                    Keep your health factor at or above 1.0 to prevent liquidation.
                  </p>

                </div>

              </div>

            </div>

          </div>

        </div>

      </div>


      {/* =====================================================
          RISK WARNING
      ===================================================== */}

      <div className="borrow-warning">

        <div className="borrow-warning-icon">
          !
        </div>

        <div>

          <strong>
            Borrowing involves risk
          </strong>

          <p>
            If your Health Factor falls below 1.0 due to ETH price drops or accrued interest,
            your collateral becomes eligible for liquidation.
          </p>

        </div>

      </div>

      {/* Transaction PIN Modal */}
      <TransactionPinModal
        isOpen={pinModalOpen}
        action="borrow"
        actionTitle="Borrow USDC"
        onSuccess={() => {
          setPinModalOpen(false)
          executeBorrow()
        }}
        onClose={() => setPinModalOpen(false)}
      />

    </div>
  )
}

export default Borrow
