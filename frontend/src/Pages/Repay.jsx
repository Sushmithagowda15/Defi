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
  MOCK_USDC_ADDRESS,
  MOCK_USDC_ABI,
} from '../utils/contracts'
import TransactionPinModal from '../Components/TransactionPinModal'

const SEPOLIA_CHAIN_ID = 11155111n

function getHealthFactorMeta(healthFactor) {
  if (healthFactor === null) {
    return {
      label: 'No Debt',
      tone: 'neutral',
      note: 'No outstanding debt · No liquidation risk',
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

function Repay() {
  const navigate = useNavigate()
  const {
    walletAddress,
    walletError,
    isSepolia,
    connectWallet,
  } = useWallet()
  const { hasPin, openPinSetup } = usePin()

  const [pinModalOpen, setPinModalOpen] = useState(false)

  const [collateralWei, setCollateralWei] = useState(0n)
  const [collateral, setCollateral] = useState('0')
  const [collateralUsd, setCollateralUsd] = useState('0')
  const [principalBorrowed, setPrincipalBorrowed] = useState('0')
  const [currentDebtWei, setCurrentDebtWei] = useState(0n)
  const [borrowed, setBorrowed] = useState('0')
  const [accruedInterest, setAccruedInterest] = useState('0')
  const [maxBorrow, setMaxBorrow] = useState('0')
  const [usdcBalanceWei, setUsdcBalanceWei] = useState(0n)
  const [usdcBalance, setUsdcBalance] = useState('0')
  const [healthFactor, setHealthFactor] = useState(null)
  const [interestRate, setInterestRate] = useState('')
  const [maxLtv, setMaxLtv] = useState('')
  const [active, setActive] = useState(false)

  const [repayAmount, setRepayAmount] = useState('')
  const [loadError, setLoadError] = useState('')
  const [formError, setFormError] = useState('')
  const [statusMessage, setStatusMessage] = useState('')
  const [isLoadingData, setIsLoadingData] = useState(false)
  const [isRepaying, setIsRepaying] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)

  const requestIdRef = useRef(0)

  const resetRepayState = useCallback(() => {
    setCollateralWei(0n)
    setCollateral('0')
    setCollateralUsd('0')
    setPrincipalBorrowed('0')
    setCurrentDebtWei(0n)
    setBorrowed('0')
    setAccruedInterest('0')
    setMaxBorrow('0')
    setUsdcBalanceWei(0n)
    setUsdcBalance('0')
    setHealthFactor(null)
    setInterestRate('')
    setMaxLtv('')
    setActive(false)
  }, [])

  const loadRepayData = useCallback(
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
        resetRepayState()
        setLoadError('')
        return
      }

      const lendingPool = new Contract(
        LENDING_POOL_ADDRESS,
        LENDING_POOL_ABI,
        provider
      )
      const usdc = new Contract(
        MOCK_USDC_ADDRESS,
        MOCK_USDC_ABI,
        provider
      )

      const [
        loan,
        debtWei,
        collateralValueWei,
        maxBorrowWei,
        rawHealthFactor,
        rawRate,
        rawLtv,
        balanceWei,
      ] = await Promise.all([
        lendingPool.loans(address),
        lendingPool.getCurrentDebt(address),
        lendingPool.getCollateralValue(address),
        lendingPool.getMaxBorrowAmount(address),
        lendingPool.getHealthFactor(address),
        lendingPool.INTEREST_RATE(),
        lendingPool.MAX_LTV(),
        usdc.balanceOf(address),
      ])

      if (!isCurrent()) return

      // LendingPool.sol units:
      // - collateralAmount & getCollateralValue & getHealthFactor: 18 decimals
      // - borrowedAmount, getCurrentDebt, getMaxBorrowAmount, USDC balance: 6 decimals
      // - INTEREST_RATE (10 = 10%), MAX_LTV (70 = 70%): whole percentages
      const loanCollateralWei = loan.collateralAmount ?? loan[0] ?? 0n
      const loanPrincipalWei = loan.borrowedAmount ?? loan[1] ?? 0n
      const loanActive = Boolean(loan.active ?? loan[3] ?? false)

      const interestWei =
        debtWei > loanPrincipalWei ? debtWei - loanPrincipalWei : 0n

      const parsedHealthFactor =
        rawHealthFactor === MaxUint256 || rawHealthFactor >= MaxUint256
          ? null
          : Number(formatUnits(rawHealthFactor, 18))

      setCollateralWei(loanCollateralWei)
      setCollateral(formatEther(loanCollateralWei))
      setCollateralUsd(formatUnits(collateralValueWei, 18))
      setPrincipalBorrowed(formatUnits(loanPrincipalWei, 6))
      setCurrentDebtWei(debtWei)
      setBorrowed(formatUnits(debtWei, 6))
      setAccruedInterest(formatUnits(interestWei, 6))
      setMaxBorrow(formatUnits(maxBorrowWei, 6))
      setUsdcBalanceWei(balanceWei)
      setUsdcBalance(formatUnits(balanceWei, 6))
      setHealthFactor(parsedHealthFactor)
      setInterestRate(Number(rawRate).toString())
      setMaxLtv(Number(rawLtv).toString())
      setActive(loanActive || debtWei > 0n)
      setLoadError('')
    },
    [resetRepayState]
  )

  useEffect(() => {
    const requestId = ++requestIdRef.current

    if (!walletAddress || !isSepolia) {
      resetRepayState()
      setRepayAmount('')
      setPinModalOpen(false)
      setLoadError('')
      setFormError('')
      setStatusMessage('')
      setIsLoadingData(false)
      return () => {
        requestIdRef.current += 1
      }
    }

    setPinModalOpen(false)

    const fetchData = async () => {
      try {
        setIsLoadingData(true)
        setLoadError('')
        await loadRepayData(walletAddress, requestId)
      } catch (error) {
        console.error('Failed to load repayment data:', error)

        if (requestId === requestIdRef.current) {
          resetRepayState()
          setLoadError(
            error?.shortMessage ||
              error?.reason ||
              error?.message ||
              'Failed to load your borrowing position from Sepolia.'
          )
        }
      } finally {
        if (requestId === requestIdRef.current) {
          setIsLoadingData(false)
        }
      }
    }

    setRepayAmount('')
    setFormError('')
    setStatusMessage('')
    fetchData()

    return () => {
      requestIdRef.current += 1
    }
  }, [
    walletAddress,
    isSepolia,
    refreshTick,
    loadRepayData,
    resetRepayState,
  ])

  const showLiveData = Boolean(
    walletAddress && isSepolia && !loadError
  )

  // =========================================================
  // REPAY INPUT & SHORTCUTS
  // =========================================================

  const handleRepayAmountChange = (event) => {
    const value = event.target.value

    if (value === '') {
      setRepayAmount('')
      setFormError('')
      setStatusMessage('')
      return
    }

    if (!/^\d*\.?\d*$/.test(value)) {
      return
    }

    if (value.includes('.') && value.split('.')[1].length > 6) {
      return
    }

    setRepayAmount(value)
    setFormError('')
    setStatusMessage('')

    const parsedWei = tryParseUsdc(value)
    if (parsedWei === null || parsedWei <= 0n) {
      setFormError('Please enter a repayment amount greater than 0.')
      return
    }

    if (parsedWei > currentDebtWei) {
      setFormError(
        `Repayment cannot exceed your current debt of ${formatUnits(
          currentDebtWei,
          6
        )} USDC.`
      )
      return
    }

    if (parsedWei > usdcBalanceWei) {
      setFormError(
        `Insufficient USDC balance. Wallet holds ${Number(
          formatUnits(usdcBalanceWei, 6)
        ).toFixed(4)} USDC.`
      )
    }
  }

  const handlePercentage = (percentageBasis) => {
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

    if (currentDebtWei <= 0n) {
      setFormError('You do not have any outstanding debt.')
      return
    }

    if (usdcBalanceWei <= 0n) {
      setFormError('You do not have any USDC available to repay.')
      return
    }

    const targetWei = (currentDebtWei * BigInt(percentageBasis)) / 100n
    const clampedWei =
      targetWei > usdcBalanceWei ? usdcBalanceWei : targetWei

    if (clampedWei <= 0n) {
      setFormError('Amount is too small to repay.')
      return
    }

    setRepayAmount(formatUnits(clampedWei, 6))
  }

  const handleMaxRepay = () => {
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

    if (currentDebtWei <= 0n) {
      setFormError('You do not have any outstanding debt.')
      return
    }

    if (usdcBalanceWei <= 0n) {
      setFormError('You do not have any USDC available to repay.')
      return
    }

    const maxRepayWei =
      usdcBalanceWei < currentDebtWei ? usdcBalanceWei : currentDebtWei
    setRepayAmount(formatUnits(maxRepayWei, 6))
  }

  // =========================================================
  // REPAY VALIDATION & PIN EXECUTION FLOW
  // =========================================================

  const handleRepaySubmit = async () => {
    if (isRepaying) return

    try {
      setFormError('')
      setStatusMessage('')

      if (!window.ethereum) {
        setFormError('MetaMask was not found.')
        return
      }

      if (!walletAddress) {
        setFormError('Please connect your wallet first.')
        return
      }

      if (!isSepolia) {
        setFormError('Please switch MetaMask to the Sepolia network before repaying.')
        return
      }

      if (currentDebtWei <= 0n) {
        setFormError('You have no outstanding debt to repay.')
        return
      }

      const parsedAmountWei = tryParseUsdc(repayAmount)
      if (parsedAmountWei === null || parsedAmountWei <= 0n) {
        setFormError('Please enter a valid USDC repayment amount greater than 0.')
        return
      }

      if (parsedAmountWei > currentDebtWei) {
        setFormError(
          `Repayment cannot exceed your current debt of ${formatUnits(
            currentDebtWei,
            6
          )} USDC.`
        )
        return
      }

      if (parsedAmountWei > usdcBalanceWei) {
        setFormError(
          `Insufficient USDC balance. Your wallet holds ${Number(
            formatUnits(usdcBalanceWei, 6)
          ).toFixed(4)} USDC.`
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
      console.error('Validation error before repay:', error)
      setFormError('Failed to initiate repayment.')
    }
  }

  const executeRepay = async () => {
    if (isRepaying) return

    try {
      setIsRepaying(true)
      setFormError('')
      setStatusMessage('Verifying network and debt balances...')

      if (!window.ethereum) {
        throw new Error('MetaMask was not found.')
      }

      const provider = new BrowserProvider(window.ethereum)
      const network = await provider.getNetwork()

      if (network.chainId !== SEPOLIA_CHAIN_ID) {
        throw new Error('Please switch MetaMask to the Sepolia network.')
      }

      const signer = await provider.getSigner()
      const signerAddress = await signer.getAddress()

      if (signerAddress.toLowerCase() !== walletAddress.toLowerCase()) {
        throw new Error(
          'Your connected wallet changed. Please reconnect and try again.'
        )
      }

      const lendingPool = new Contract(
        LENDING_POOL_ADDRESS,
        LENDING_POOL_ABI,
        signer
      )
      const usdc = new Contract(
        MOCK_USDC_ADDRESS,
        MOCK_USDC_ABI,
        signer
      )

      const amount = parseUnits(repayAmount.trim(), 6)

      const [freshDebt, freshBalance, allowance] = await Promise.all([
        lendingPool.getCurrentDebt(walletAddress),
        usdc.balanceOf(walletAddress),
        usdc.allowance(walletAddress, LENDING_POOL_ADDRESS),
      ])

      if (freshDebt === 0n) {
        throw new Error('You have no outstanding debt left to repay.')
      }

      if (amount > freshDebt) {
        throw new Error(
          `Repayment cannot exceed your current debt of ${formatUnits(
            freshDebt,
            6
          )} USDC.`
        )
      }

      if (freshBalance < amount) {
        throw new Error(
          `Insufficient USDC balance. Your balance is ${formatUnits(
            freshBalance,
            6
          )} USDC.`
        )
      }

      if (allowance < amount) {
        setStatusMessage('Approve USDC spending in MetaMask...')
        const approvalTx = await usdc.approve(LENDING_POOL_ADDRESS, amount)
        setStatusMessage('Approval submitted. Waiting for confirmation...')
        await approvalTx.wait()
      }

      setStatusMessage('Checking repayment conditions...')
      await lendingPool.repay.staticCall(amount)

      setStatusMessage('Confirm the repayment in MetaMask...')
      const tx = await lendingPool.repay(amount)
      setStatusMessage('Repayment submitted. Waiting for confirmation...')
      const receipt = await tx.wait()

      if (!receipt || receipt.status !== 1) {
        throw new Error('The repayment transaction was not confirmed successfully.')
      }

      setRepayAmount('')
      await loadRepayData(walletAddress, requestIdRef.current)
      setStatusMessage('Repayment successful. Your debt has been refreshed.')
    } catch (error) {
      console.error('Repayment failed:', error)
      setStatusMessage('')

      if (error?.code === 'ACTION_REJECTED' || error?.code === 4001) {
        setFormError('Transaction was rejected in your wallet.')
      } else {
        setFormError(
          error?.reason ||
            error?.shortMessage ||
            error?.info?.error?.message ||
            error?.message ||
            'Repayment failed.'
        )
      }
    } finally {
      setIsRepaying(false)
    }
  }

  // =========================================================
  // DISPLAY VALUES & DERIVED METRICS
  // =========================================================

  const collateralNumber = Number(collateral) || 0
  const collateralUsdNumber = Number(collateralUsd) || 0
  const principalNumber = Number(principalBorrowed) || 0
  const borrowedNumber = Number(borrowed) || 0
  const accruedInterestNumber = Number(accruedInterest) || 0
  const maxBorrowNumber = Number(maxBorrow) || 0
  const usdcBalanceNumber = Number(usdcBalance) || 0
  const repaymentNumber = Number(repayAmount) || 0

  const currentLtvPercent =
    collateralUsdNumber > 0
      ? (borrowedNumber / collateralUsdNumber) * 100
      : 0

  const afterRepayment = Math.max(borrowedNumber - repaymentNumber, 0)

  const repaymentSharePercent =
    borrowedNumber > 0 && repaymentNumber > 0
      ? Math.min(100, (repaymentNumber / borrowedNumber) * 100)
      : 0

  const projectedHealthFactor =
    showLiveData && repaymentNumber > 0 && borrowedNumber > 0
      ? afterRepayment > 0 && maxBorrowNumber > 0
        ? maxBorrowNumber / afterRepayment
        : null
      : healthFactor

  const hfMeta = getHealthFactorMeta(healthFactor)

  const healthBarPercentage =
    !showLiveData || healthFactor === null
      ? 0
      : !Number.isFinite(healthFactor)
        ? 100
        : Math.min(100, Math.max(0, (healthFactor / 2) * 100))

  const displayedHealthFactor = !showLiveData
    ? '--'
    : isLoadingData
      ? 'Loading...'
      : healthFactor === null
        ? 'No Debt'
        : healthFactor.toFixed(2)

  const handleWalletAction = async () => {
    try {
      await connectWallet()
    } catch (error) {
      console.error('Wallet action error:', error)
    }
  }

  return (
    <div className="repay-page">

      {/* ================================
          PAGE HEADER
          ================================ */}

      <div className="page-header repay-page-header">

        <div>
          <p className="eyebrow">
            LENDING
          </p>

          <h1>
            Repay
          </h1>

          <p className="subtitle">
            Repay your outstanding USDC debt and improve your collateral health factor.
          </p>
        </div>

        <div className="repay-header-actions">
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
              disabled={isLoadingData || isRepaying}
            >
              {isLoadingData ? 'Refreshing...' : 'Refresh'}
            </button>
          )}
        </div>

      </div>


      {loadError && (
        <div className="repay-feedback-banner repay-feedback-banner--error">
          <span>{loadError}</span>
          <button
            type="button"
            className="secondary-btn"
            onClick={() => setRefreshTick((prev) => prev + 1)}
            disabled={isLoadingData}
          >
            Retry
          </button>
        </div>
      )}


      {/* ================================
          MAIN LAYOUT
          ================================ */}

      <div className="repay-layout">

        {/* ================================
            REPAY PANEL
            ================================ */}

        <div className="repay-panel">

          <div className="repay-panel-header">

            <div>

              <p className="panel-eyebrow">
                REPAY ASSET
              </p>

              <h2>
                Repay Borrowed USDC
              </h2>

              <p>
                Repay principal and accrued interest to lower your LTV and liquidation risk.
              </p>

            </div>

            <div className="repay-asset-icon">
              $
            </div>

          </div>


          {/* ================================
              OUTSTANDING DEBT
              ================================ */}

          <div className="debt-box">

            <div className="debt-header">

              <div>

                <span>
                  Total Amount Due
                </span>

                <strong>
                  {isLoadingData && walletAddress && isSepolia
                    ? 'Loading...'
                    : showLiveData
                      ? `${borrowedNumber.toFixed(6)} USDC`
                      : '-- USDC'}
                </strong>

              </div>

              <div className="debt-status">
                {!walletAddress
                  ? 'DISCONNECTED'
                  : !isSepolia
                    ? 'WRONG NETWORK'
                    : isLoadingData
                      ? 'LOADING'
                      : active
                        ? 'ACTIVE'
                        : 'INACTIVE'}
              </div>

            </div>

            <div className="debt-details">

              <div>

                <span>
                  Principal Borrowed
                </span>

                <strong>
                  {isLoadingData && walletAddress && isSepolia
                    ? 'Loading...'
                    : showLiveData
                      ? `${principalNumber.toFixed(6)} USDC`
                      : '-- USDC'}
                </strong>

              </div>

              <div>

                <span>
                  Accrued Interest
                </span>

                <strong>
                  {isLoadingData && walletAddress && isSepolia
                    ? 'Loading...'
                    : showLiveData
                      ? `${accruedInterestNumber.toFixed(6)} USDC`
                      : '-- USDC'}
                </strong>

              </div>

              <div>

                <span>
                  USDC Wallet Balance
                </span>

                <strong>
                  {isLoadingData && walletAddress && isSepolia
                    ? 'Loading...'
                    : showLiveData
                      ? `${usdcBalanceNumber.toFixed(4)} USDC`
                      : '-- USDC'}
                </strong>

              </div>

            </div>

          </div>


          {/* ================================
              REPAYMENT AMOUNT
              ================================ */}

          <div className="repay-amount-section">

            <div className="repay-label-row">

              <label htmlFor="repay-usdc-input">
                Amount to Repay
              </label>

              <span>
                Outstanding:{' '}
                {isLoadingData && walletAddress && isSepolia
                  ? 'Loading...'
                  : showLiveData
                    ? `${borrowedNumber.toFixed(6)} USDC`
                    : '-- USDC'}
              </span>

            </div>

            <div className="repay-input">

              <input
                id="repay-usdc-input"
                type="number"
                placeholder="0.00"
                min="0"
                step="0.000001"
                value={repayAmount}
                onChange={handleRepayAmountChange}
                disabled={
                  !showLiveData ||
                  isLoadingData ||
                  isRepaying ||
                  currentDebtWei <= 0n
                }
              />

              <div className="repay-input-controls">
                <span className="repay-token-pill">
                  <span>$</span>
                  USDC
                </span>

                <button
                  type="button"
                  className="repay-asset-selector"
                  onClick={handleMaxRepay}
                  disabled={
                    !showLiveData ||
                    isLoadingData ||
                    isRepaying ||
                    currentDebtWei <= 0n ||
                    usdcBalanceWei <= 0n
                  }
                >
                  MAX
                </button>
              </div>

            </div>

            {/* Percentage shortcuts */}

            <div className="repay-shortcuts">

              <button
                type="button"
                onClick={() => handlePercentage(25)}
                disabled={
                  !showLiveData ||
                  isLoadingData ||
                  isRepaying ||
                  currentDebtWei <= 0n ||
                  usdcBalanceWei <= 0n
                }
              >
                25%
              </button>

              <button
                type="button"
                onClick={() => handlePercentage(50)}
                disabled={
                  !showLiveData ||
                  isLoadingData ||
                  isRepaying ||
                  currentDebtWei <= 0n ||
                  usdcBalanceWei <= 0n
                }
              >
                50%
              </button>

              <button
                type="button"
                onClick={() => handlePercentage(75)}
                disabled={
                  !showLiveData ||
                  isLoadingData ||
                  isRepaying ||
                  currentDebtWei <= 0n ||
                  usdcBalanceWei <= 0n
                }
              >
                75%
              </button>

              <button
                type="button"
                onClick={handleMaxRepay}
                disabled={
                  !showLiveData ||
                  isLoadingData ||
                  isRepaying ||
                  currentDebtWei <= 0n ||
                  usdcBalanceWei <= 0n
                }
              >
                MAX
              </button>

            </div>

            {showLiveData && borrowedNumber > 0 && repaymentNumber > 0 && (
              <div className="repay-projection-note">
                <span>
                  Repays {repaymentSharePercent.toFixed(1)}% of debt · Remaining{' '}
                  {afterRepayment.toFixed(4)} USDC
                </span>
                <strong>
                  {projectedHealthFactor === null
                    ? 'After repay: No Debt'
                    : `Est. HF ${projectedHealthFactor.toFixed(2)}`}
                </strong>
              </div>
            )}

          </div>


          {/* ================================
              REPAYMENT INFORMATION
              ================================ */}

          <div className="repay-info-grid">

            <div className="repay-info-card">

              <span>
                Current Debt
              </span>

              <strong>
                {isLoadingData && walletAddress && isSepolia
                  ? 'Loading...'
                  : showLiveData
                    ? `${borrowedNumber.toFixed(4)} USDC`
                    : '-- USDC'}
              </strong>

            </div>

            <div className="repay-info-card">

              <span>
                Borrow Interest Rate
              </span>

              <strong>
                {showLiveData && interestRate
                  ? `${interestRate}%`
                  : '-- %'}
              </strong>

            </div>

            <div className="repay-info-card">

              <span>
                After Repayment
              </span>

              <strong>
                {isLoadingData && walletAddress && isSepolia
                  ? 'Loading...'
                  : showLiveData
                    ? `${afterRepayment.toFixed(4)} USDC`
                    : '-- USDC'}
              </strong>

            </div>

          </div>


          {/* ================================
              HEALTH FACTOR
              ================================ */}

          <div className="repay-health-box">

            <div className="repay-health-icon">
              ♥
            </div>

            <div className="repay-health-content">

              <div className="repay-health-heading">

                <span>
                  Health Factor
                </span>

                <div className="repay-hf-status">
                  <strong>
                    {displayedHealthFactor}
                  </strong>

                  {showLiveData && !isLoadingData && (
                    <span className={`repay-hf-badge repay-hf-badge--${hfMeta.tone}`}>
                      {hfMeta.label}
                    </span>
                  )}
                </div>

              </div>

              <div className="repay-health-bar">

                <div
                  className={`repay-health-fill repay-health-fill--${hfMeta.tone}`}
                  style={{
                    width: `${healthBarPercentage}%`,
                  }}
                />

              </div>

              <p>
                {!walletAddress
                  ? 'Connect your wallet to calculate your position health factor.'
                  : !isSepolia
                    ? 'Switch MetaMask to Sepolia to view protocol health.'
                    : loadError
                      ? 'Unavailable while debt data cannot be read.'
                      : hfMeta.note}
              </p>

            </div>

          </div>


          {/* ================================
              ACTION BUTTON
              ================================ */}

          <button
            type="button"
            className="repay-submit-btn"
            onClick={handleRepaySubmit}
            disabled={
              !showLiveData ||
              isLoadingData ||
              isRepaying ||
              currentDebtWei <= 0n ||
              usdcBalanceWei <= 0n
            }
          >
            {isRepaying
              ? 'Processing...'
              : !walletAddress
                ? 'Connect Wallet to Repay'
                : !isSepolia
                  ? 'Switch to Sepolia'
                  : isLoadingData
                    ? 'Loading Debt...'
                    : currentDebtWei <= 0n
                      ? 'No Outstanding Debt'
                      : usdcBalanceWei <= 0n
                        ? 'Insufficient USDC Balance'
                        : 'Repay USDC'}
          </button>


          {(walletError || formError) && (
            <p className="wallet-error">
              {walletError || formError}
            </p>
          )}

          {statusMessage && (
            <p className="transaction-note">
              {statusMessage}
            </p>
          )}

          <p className="repay-note">
            {!walletAddress
              ? 'Connect your wallet from the top navigation to view your debt and make a repayment.'
              : !isSepolia
                ? 'Wrong network detected. Switch MetaMask to Sepolia to repay your loan.'
                : 'Your debt, collateral value, USDC balance and health factor are read live from Sepolia.'}
          </p>

          {showLiveData && !isLoadingData && currentDebtWei <= 0n && (
            <div className="repay-quick-link">
              <button
                type="button"
                className="secondary-btn"
                onClick={() => navigate('/borrow')}
              >
                {collateralWei > 0n ? 'Borrow USDC' : 'Go to Lend / Borrow'}
              </button>
            </div>
          )}

        </div>


        {/* ================================
            RIGHT SIDE
            ================================ */}

        <div className="repay-side">

          {/* ================================
              CURRENT POSITION
              ================================ */}

          <div className="repay-side-panel">

            <div className="side-panel-header">

              <div>

                <p className="panel-eyebrow">
                  YOUR POSITION
                </p>

                <h3>
                  Debt Position
                </h3>

              </div>

              <span className="repay-position-status">
                {!walletAddress
                  ? 'INACTIVE'
                  : !isSepolia
                    ? 'WRONG NETWORK'
                    : isLoadingData
                      ? 'LOADING'
                      : active
                        ? 'ACTIVE'
                        : 'INACTIVE'}
              </span>

            </div>

            <div className="repay-position">

              <div className="repay-position-row">

                <span>
                  ETH Collateral
                </span>

                <strong>
                  {showLiveData
                    ? `${collateralNumber.toFixed(6)} ETH ($${collateralUsdNumber.toFixed(2)})`
                    : '-- ETH'}
                </strong>

              </div>

              <div className="repay-position-row">

                <span>
                  Principal Borrowed
                </span>

                <strong>
                  {showLiveData
                    ? `${principalNumber.toFixed(4)} USDC`
                    : '-- USDC'}
                </strong>

              </div>

              <div className="repay-position-row">

                <span>
                  Outstanding Debt
                </span>

                <strong>
                  {showLiveData
                    ? `${borrowedNumber.toFixed(4)} USDC`
                    : '-- USDC'}
                </strong>

              </div>

              <div className="repay-position-row">

                <span>
                  Current LTV
                </span>

                <strong>
                  {showLiveData
                    ? `${currentLtvPercent.toFixed(2)}% / ${maxLtv || '70'}%`
                    : '-- %'}
                </strong>

              </div>

              <div className="repay-position-row">

                <span>
                  Borrow Interest
                </span>

                <strong>
                  {showLiveData && interestRate
                    ? `${interestRate}%`
                    : '-- %'}
                </strong>

              </div>

              <div className="repay-position-row">

                <span>
                  Health Factor
                </span>

                <strong>
                  {displayedHealthFactor === 'No Debt' ||
                  displayedHealthFactor === '--' ||
                  displayedHealthFactor === 'Loading...'
                    ? displayedHealthFactor
                    : `${displayedHealthFactor} (${hfMeta.label})`}
                </strong>

              </div>

            </div>

            {showLiveData && (
              <div className="repay-side-actions">
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => navigate('/lend')}
                >
                  Lend / Withdraw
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


          {/* ================================
              REPAYMENT GUIDE
              ================================ */}

          <div className="repay-side-panel">

            <div className="side-panel-header">

              <div>

                <p className="panel-eyebrow">
                  REPAYMENT GUIDE
                </p>

                <h3>
                  How Repayment Works
                </h3>

              </div>

            </div>

            <div className="repayment-steps">

              <div className="repayment-step">

                <div className="repay-step-number">
                  01
                </div>

                <div>

                  <strong>
                    Review Outstanding Debt
                  </strong>

                  <p>
                    Check your principal borrowed, accrued interest, and USDC balance.
                  </p>

                </div>

              </div>

              <div className="repayment-step">

                <div className="repay-step-number">
                  02
                </div>

                <div>

                  <strong>
                    Verify PIN &amp; Approve USDC
                  </strong>

                  <p>
                    Confirm your Transaction PIN and approve USDC allowance if required.
                  </p>

                </div>

              </div>

              <div className="repayment-step">

                <div className="repay-step-number">
                  03
                </div>

                <div>

                  <strong>
                    Confirm Repayment
                  </strong>

                  <p>
                    Debt, LTV, and Health Factor update automatically after block confirmation.
                  </p>

                </div>

              </div>

            </div>

          </div>

        </div>

      </div>


      {/* ================================
          INFORMATION
          ================================ */}

      <div className="repay-info-note">

        <div className="repay-info-icon">
          ◆
        </div>

        <div>

          <strong>
            Why repay your loan?
          </strong>

          <p>
            Repaying USDC lowers your outstanding debt, stops interest accrual on the repaid portion,
            reduces LTV, and keeps your Health Factor safely above the 1.0 liquidation threshold.
          </p>

        </div>

      </div>

      {/* Transaction PIN Modal */}
      <TransactionPinModal
        isOpen={pinModalOpen}
        action="repay"
        actionTitle="Repay USDC"
        onSuccess={() => {
          setPinModalOpen(false)
          executeRepay()
        }}
        onClose={() => setPinModalOpen(false)}
      />
    </div>
  )
}

export default Repay
