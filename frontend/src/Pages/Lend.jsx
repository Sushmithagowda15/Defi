import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  BrowserProvider,
  Contract,
  formatEther,
  formatUnits,
  parseEther,
} from 'ethers'

import { useWallet } from '../context/WalletContext'
import { usePin } from '../context/PinContext'

import {
  LENDING_POOL_ADDRESS,
  LENDING_POOL_ABI,
} from '../utils/contracts'

import TransactionPinModal from '../Components/TransactionPinModal'

const SEPOLIA_CHAIN_ID = 11155111n
const GAS_RESERVE_ETH = '0.0001'
const GAS_RESERVE_WEI = parseEther(GAS_RESERVE_ETH)

function hasValidPrecision(value, maxDecimals) {
  if (!value.includes('.')) return true
  const [, decimals = ''] = value.split('.')
  return decimals.length <= maxDecimals
}

function tryParseEther(value) {
  const trimmed = String(value || '').trim()
  if (!trimmed || !/^\d+(\.\d+)?$/.test(trimmed)) {
    return null
  }
  if (!hasValidPrecision(trimmed, 18)) {
    return null
  }
  try {
    return parseEther(trimmed)
  } catch {
    return null
  }
}

function formatEthFloorSix(weiValue) {
  if (!weiValue || weiValue <= 0n) return ''
  const flooredWei = (weiValue / 1000000000000n) * 1000000000000n
  const formatted = formatEther(flooredWei)
  return Number(formatted) > 0 ? formatted : formatEther(weiValue)
}


function Lend() {
  const navigate = useNavigate()
  const {
    walletAddress,
    walletError,
    isSepolia,
    connectWallet,
  } = useWallet()
  const { hasPin, openPinSetup } = usePin()

  const [formError, setFormError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [statusMessage, setStatusMessage] = useState('')

  const [walletBalanceWei, setWalletBalanceWei] = useState(0n)
  const [suppliedWei, setSuppliedWei] = useState(0n)
  const [withdrawableWei, setWithdrawableWei] = useState(0n)
  const [collateralUsd, setCollateralUsd] = useState('0')
  const [currentDebt, setCurrentDebt] = useState('0')
  const [interestRate, setInterestRate] = useState('')
  const [maxLtv, setMaxLtv] = useState('')

  const [amount, setAmount] = useState('')
  const [withdrawAmount, setWithdrawAmount] = useState('')

  const [isLoadingPosition, setIsLoadingPosition] = useState(false)
  const [loading, setLoading] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)

  // Transaction PIN Modal State
  const [pinModalOpen, setPinModalOpen] = useState(false)
  const [pendingAction, setPendingAction] = useState(null)

  const requestIdRef = useRef(0)

  const resetPositionState = useCallback(() => {
    setWalletBalanceWei(0n)
    setSuppliedWei(0n)
    setWithdrawableWei(0n)
    setCollateralUsd('0')
    setCurrentDebt('0')
    setInterestRate('')
    setMaxLtv('')
  }, [])


  // =========================================
  // LOAD LENDING POSITION FROM BLOCKCHAIN
  // =========================================

  const loadLendingPosition = useCallback(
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
        balanceWei,
        loan,
        collateralValueWei,
        currentDebtWei,
        maxBorrowWei,
        rawInterestRate,
        rawMaxLtv,
      ] = await Promise.all([
        provider.getBalance(address),
        lendingPool.loans(address),
        lendingPool.getCollateralValue(address),
        lendingPool.getCurrentDebt(address),
        lendingPool.getMaxBorrowAmount(address),
        lendingPool.INTEREST_RATE(),
        lendingPool.MAX_LTV(),
      ])

      if (!isCurrent()) return

      const collateralWei = loan.collateralAmount ?? loan[0] ?? 0n
      const principalWei = loan.borrowedAmount ?? loan[1] ?? 0n

      let maxWithdrawWei = 0n
      if (collateralWei > 0n) {
        if (principalWei === 0n && currentDebtWei === 0n) {
          maxWithdrawWei = collateralWei
        } else if (maxBorrowWei > currentDebtWei && maxBorrowWei > 0n) {
          const rawMax =
            (collateralWei * (maxBorrowWei - currentDebtWei)) / maxBorrowWei
          maxWithdrawWei = rawMax > 1n ? rawMax - 1n : 0n
        }
      }

      setWalletBalanceWei(balanceWei)
      setSuppliedWei(collateralWei)
      setWithdrawableWei(maxWithdrawWei)
      setCollateralUsd(formatUnits(collateralValueWei, 18))
      setCurrentDebt(formatUnits(currentDebtWei, 6))
      setInterestRate(Number(rawInterestRate).toString())
      setMaxLtv(Number(rawMaxLtv).toString())
      setLoadError('')
    },
    [resetPositionState]
  )

  useEffect(() => {
    const requestId = ++requestIdRef.current

    if (!walletAddress || !isSepolia) {
      resetPositionState()
      setAmount('')
      setWithdrawAmount('')
      setPinModalOpen(false)
      setPendingAction(null)
      setFormError('')
      setLoadError('')
      setStatusMessage('')
      setIsLoadingPosition(false)
      return () => {
        requestIdRef.current += 1
      }
    }

    setPinModalOpen(false)
    setPendingAction(null)

    const loadData = async () => {
      try {
        setIsLoadingPosition(true)
        setLoadError('')
        await loadLendingPosition(walletAddress, requestId)
      } catch (error) {
        console.error('Failed to load lending position:', error)

        if (requestId === requestIdRef.current) {
          resetPositionState()
          setLoadError(
            error?.shortMessage ||
              error?.reason ||
              error?.message ||
              'Failed to load lending data from Sepolia.'
          )
        }
      } finally {
        if (requestId === requestIdRef.current) {
          setIsLoadingPosition(false)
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
    loadLendingPosition,
    resetPositionState,
  ])

  const showLiveData = Boolean(
    walletAddress && isSepolia && !loadError
  )


  // =========================================
  // MAX DEPOSIT BUTTON
  // =========================================

  const handleMax = () => {
    setFormError('')
    setStatusMessage('')

    if (!walletAddress) {
      setFormError('Connect your wallet first.')
      return
    }

    if (!isSepolia) {
      setFormError('Switch MetaMask to Sepolia first.')
      return
    }

    if (walletBalanceWei <= 0n) {
      setFormError('Your wallet does not have enough ETH.')
      return
    }

    if (walletBalanceWei <= GAS_RESERVE_WEI) {
      setFormError(
        `Your ETH balance is too low to supply while keeping ${GAS_RESERVE_ETH} ETH for gas.`
      )
      return
    }

    const maxSupplyWei = walletBalanceWei - GAS_RESERVE_WEI
    setAmount(formatEthFloorSix(maxSupplyWei))
  }


  // =========================================
  // AMOUNT CHANGE (DEPOSIT)
  // =========================================

  const handleAmountChange = (event) => {
    const value = event.target.value

    if (value !== '' && (!/^\d*\.?\d*$/.test(value) || !hasValidPrecision(value, 18))) {
      return
    }

    setAmount(value)
    setFormError('')
    setStatusMessage('')

    if (!value) {
      return
    }

    const parsedWei = tryParseEther(value)
    if (parsedWei === null || parsedWei <= 0n) {
      setFormError('Please enter an amount greater than 0.')
      return
    }

    if (parsedWei > walletBalanceWei) {
      setFormError('Amount exceeds your available ETH balance.')
      return
    }

    if (parsedWei > walletBalanceWei - GAS_RESERVE_WEI) {
      setFormError(
        `Keep at least ${GAS_RESERVE_ETH} ETH for gas fees.`
      )
    }
  }


  // =========================================
  // WITHDRAW INPUT & MAX
  // =========================================

  const handleWithdrawMax = () => {
    setFormError('')
    setStatusMessage('')

    if (!walletAddress) {
      setFormError('Connect your wallet first.')
      return
    }

    if (!isSepolia) {
      setFormError('Switch MetaMask to Sepolia first.')
      return
    }

    if (suppliedWei <= 0n) {
      setFormError('You have no supplied collateral to withdraw.')
      return
    }

    if (withdrawableWei <= 0n) {
      setFormError(
        `Your collateral is securing active debt at the ${maxLtv || '70'}% LTV limit. Repay USDC debt before withdrawing.`
      )
      return
    }

    setWithdrawAmount(formatEther(withdrawableWei))
  }

  const handleWithdrawAmountChange = (event) => {
    const value = event.target.value

    if (value !== '' && (!/^\d*\.?\d*$/.test(value) || !hasValidPrecision(value, 18))) {
      return
    }

    setWithdrawAmount(value)
    setFormError('')
    setStatusMessage('')

    if (!value) {
      return
    }

    const parsedWei = tryParseEther(value)
    if (parsedWei === null || parsedWei <= 0n) {
      setFormError('Enter a withdrawal amount greater than zero.')
      return
    }

    if (parsedWei > suppliedWei) {
      setFormError('Withdrawal amount exceeds your supplied collateral.')
      return
    }

    if (parsedWei > withdrawableWei) {
      setFormError(
        `Amount exceeds your withdrawable collateral (${Number(
          formatEther(withdrawableWei)
        ).toFixed(6)} ETH) while keeping active debt within ${maxLtv || '70'}% LTV.`
      )
    }
  }


  // =========================================
  // SUPPLY ETH
  // =========================================

  const handleSupply = async () => {
    setFormError('')
    setStatusMessage('')

    try {
      if (!window.ethereum) {
        setFormError('MetaMask is not installed.')
        return
      }

      if (!walletAddress) {
        setFormError('Connect your wallet from the top navigation first.')
        return
      }

      if (!isSepolia) {
        setFormError('Switch MetaMask to the Sepolia network before supplying ETH.')
        return
      }

      const valueWei = tryParseEther(amount)
      if (valueWei === null || valueWei <= 0n) {
        setFormError('Please enter a valid ETH amount greater than 0.')
        return
      }

      if (valueWei > walletBalanceWei) {
        setFormError('Amount exceeds your available ETH balance.')
        return
      }

      if (
        walletBalanceWei <= GAS_RESERVE_WEI ||
        valueWei > walletBalanceWei - GAS_RESERVE_WEI
      ) {
        setFormError(
          `You need to keep at least ${GAS_RESERVE_ETH} ETH for gas fees.`
        )
        return
      }

      // If user has no PIN yet, prompt initial setup
      if (hasPin === false) {
        openPinSetup()
        return
      }

      // Open PIN verification modal
      setPendingAction('deposit')
      setPinModalOpen(true)
    } catch (error) {
      console.error('Validation error before supply:', error)
      setFormError('Failed to initiate supply transaction.')
    }
  }

  const executeSupply = async () => {
    setFormError('')
    setStatusMessage('')
    setLoading(true)

    try {
      if (!window.ethereum) {
        throw new Error('MetaMask is not installed.')
      }

      const provider = new BrowserProvider(window.ethereum)
      const network = await provider.getNetwork()

      if (network.chainId !== SEPOLIA_CHAIN_ID) {
        throw new Error('Switch MetaMask to Sepolia before supplying ETH.')
      }

      const signer = await provider.getSigner()
      const signerAddress = await signer.getAddress()

      if (signerAddress.toLowerCase() !== walletAddress.toLowerCase()) {
        throw new Error('Wallet account changed. Please try the transaction again.')
      }

      const lendingPool = new Contract(
        LENDING_POOL_ADDRESS,
        LENDING_POOL_ABI,
        signer
      )

      const value = parseEther(amount.trim())

      setStatusMessage('Confirm the transaction in MetaMask...')
      const transaction = await lendingPool.depositCollateral({
        value,
      })

      setStatusMessage('Transaction submitted. Waiting for confirmation...')
      await transaction.wait()

      setStatusMessage('ETH supplied successfully!')
      setAmount('')

      await loadLendingPosition(walletAddress, requestIdRef.current)
    } catch (error) {
      console.error('Supply transaction failed:', error)
      setStatusMessage('')

      if (
        error?.code === 'ACTION_REJECTED' ||
        error?.code === 4001
      ) {
        setFormError('Transaction rejected in MetaMask.')
      } else {
        setFormError(
          error?.reason ||
            error?.shortMessage ||
            error?.message ||
            'Supply transaction failed.'
        )
      }
    } finally {
      setLoading(false)
    }
  }


  // =========================================
  // WITHDRAW COLLATERAL
  // =========================================

  const handleWithdraw = async () => {
    setFormError('')
    setStatusMessage('')

    try {
      if (!window.ethereum) {
        setFormError('MetaMask is not installed.')
        return
      }

      if (!walletAddress) {
        setFormError('Connect your wallet first.')
        return
      }

      if (!isSepolia) {
        setFormError('Switch MetaMask to the Sepolia network before withdrawing.')
        return
      }

      const withdrawWei = tryParseEther(withdrawAmount)
      if (withdrawWei === null || withdrawWei <= 0n) {
        setFormError('Enter a valid withdrawal amount greater than zero.')
        return
      }

      if (withdrawWei > suppliedWei) {
        setFormError('Withdrawal amount exceeds your supplied collateral.')
        return
      }

      if (withdrawWei > withdrawableWei) {
        setFormError(
          `Withdrawal would exceed the ${maxLtv || '70'}% maximum LTV for your current debt.`
        )
        return
      }

      // If user has no PIN yet, prompt initial setup
      if (hasPin === false) {
        openPinSetup()
        return
      }

      // Open PIN verification modal
      setPendingAction('withdraw')
      setPinModalOpen(true)
    } catch (error) {
      console.error('Validation error before withdraw:', error)
      setFormError('Failed to initiate withdrawal.')
    }
  }

  const executeWithdraw = async () => {
    setFormError('')
    setStatusMessage('')
    setLoading(true)

    try {
      if (!window.ethereum) {
        throw new Error('MetaMask is not installed.')
      }

      const provider = new BrowserProvider(window.ethereum)
      const network = await provider.getNetwork()

      if (network.chainId !== SEPOLIA_CHAIN_ID) {
        throw new Error('Switch MetaMask to Sepolia before withdrawing.')
      }

      const signer = await provider.getSigner()
      const signerAddress = await signer.getAddress()

      if (signerAddress.toLowerCase() !== walletAddress.toLowerCase()) {
        throw new Error('Wallet account changed. Please try the transaction again.')
      }

      const lendingPool = new Contract(
        LENDING_POOL_ADDRESS,
        LENDING_POOL_ABI,
        signer
      )

      const withdrawWei = parseEther(withdrawAmount.trim())

      setStatusMessage('Validating withdrawal conditions...')
      await lendingPool.withdrawCollateral.staticCall(withdrawWei)

      setStatusMessage('Confirm the withdrawal in MetaMask...')
      const transaction = await lendingPool.withdrawCollateral(withdrawWei)

      setStatusMessage('Withdrawal submitted. Waiting for confirmation...')
      await transaction.wait()

      setStatusMessage('Collateral withdrawn successfully!')
      setWithdrawAmount('')

      await loadLendingPosition(walletAddress, requestIdRef.current)
    } catch (error) {
      console.error('Withdraw transaction failed:', error)
      setStatusMessage('')

      if (error?.code === 'ACTION_REJECTED' || error?.code === 4001) {
        setFormError('Transaction rejected in MetaMask.')
      } else {
        setFormError(
          error?.reason ||
            error?.shortMessage ||
            error?.message ||
            'Withdrawal failed.'
        )
      }
    } finally {
      setLoading(false)
    }
  }


  // =========================================
  // DISPLAY VALUES
  // =========================================

  const walletBalanceNumber = Number(formatEther(walletBalanceWei)) || 0
  const suppliedNumber = Number(formatEther(suppliedWei)) || 0
  const withdrawableNumber = Number(formatEther(withdrawableWei)) || 0
  const collateralUsdNumber = Number(collateralUsd) || 0
  const currentDebtNumber = Number(currentDebt) || 0

  const formattedWalletBalance = showLiveData
    ? isLoadingPosition
      ? 'Loading...'
      : `${walletBalanceNumber.toFixed(6)} ETH`
    : '-- ETH'

  const formattedSuppliedAmount = showLiveData
    ? isLoadingPosition
      ? 'Loading...'
      : `${suppliedNumber.toFixed(6)} ETH`
    : '-- ETH'

  const formattedWithdrawableAmount = showLiveData
    ? isLoadingPosition
      ? 'Loading...'
      : `${withdrawableNumber.toFixed(6)} ETH`
    : '-- ETH'

  const formattedCollateralUsd = showLiveData
    ? isLoadingPosition
      ? 'Loading...'
      : `$${collateralUsdNumber.toFixed(2)}`
    : '--'

  const formattedCurrentDebt = showLiveData
    ? isLoadingPosition
      ? 'Loading...'
      : `${currentDebtNumber.toFixed(4)} USDC`
    : '-- USDC'

  const formattedInterestRate = showLiveData && interestRate
    ? `${interestRate}%`
    : '-- %'

  const formattedMaxLtv = showLiveData && maxLtv
    ? `${maxLtv}%`
    : '-- %'

  const handleWalletAction = async () => {
    try {
      await connectWallet()
    } catch (error) {
      console.error('Wallet connection error:', error)
    }
  }


  // =========================================
  // UI
  // =========================================

  return (

    <div className="lend-page">


      {/* =====================================
          PAGE HEADER
      ===================================== */}

      <div className="page-header lend-page-header">

        <div>
          <p className="eyebrow">
            LENDING
          </p>

          <h1>
            Lend ETH
          </h1>

          <p className="subtitle">
            Supply ETH to the lending pool, manage withdrawals and track your collateral position.
          </p>
        </div>

        <div className="lend-header-actions">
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
              disabled={isLoadingPosition || loading}
            >
              {isLoadingPosition ? 'Refreshing...' : 'Refresh'}
            </button>
          )}
        </div>

      </div>


      {loadError && (
        <div className="lend-feedback-banner lend-feedback-banner--error">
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


      <div className="lend-layout">


        {/* =====================================
            MAIN LENDING PANEL
        ===================================== */}

        <div className="lend-panel">


          <div className="lend-panel-header">

            <div>

              <p className="panel-eyebrow">
                SUPPLY &amp; WITHDRAW
              </p>

              <h2>
                Deposit or Withdraw ETH
              </h2>

              <p>
                Supply ETH to the LendingPool smart contract or withdraw unlocked collateral.
              </p>

            </div>


            <div className="lend-asset-icon">
              Ξ
            </div>

          </div>


          {/* AVAILABLE BALANCE */}

          <div className="balance-row">

            <span>
              Available Wallet Balance
            </span>

            <strong>
              {formattedWalletBalance}
            </strong>

          </div>


          {/* DEPOSIT AMOUNT INPUT */}

          <div className="amount-section">

            <div className="amount-label-row">

              <label htmlFor="lend-supply-input">
                Amount to Supply
              </label>

              <span>
                Balance: {formattedWalletBalance}
              </span>

            </div>


            <div className="amount-input">

              <input
                id="lend-supply-input"
                type="number"
                placeholder="0.00"
                min="0"
                step="0.000001"
                value={amount}
                onChange={handleAmountChange}
                disabled={!showLiveData || loading || isLoadingPosition}
              />


              <div className="lend-input-controls">
                <span className="lend-token-pill">
                  <span>Ξ</span>
                  ETH
                </span>

                <button
                  type="button"
                  className="asset-selector"
                  onClick={handleMax}
                  disabled={!showLiveData || loading || isLoadingPosition}
                >
                  MAX
                </button>
              </div>

            </div>

            <button
              type="button"
              className="lend-submit-btn"
              onClick={handleSupply}
              disabled={!showLiveData || loading || isLoadingPosition}
            >
              {loading && pendingAction !== 'withdraw'
                ? 'Processing...'
                : !walletAddress
                  ? 'Connect Wallet to Supply'
                  : !isSepolia
                    ? 'Switch to Sepolia'
                    : 'Supply ETH'}
            </button>

          </div>


          {/* WITHDRAW COLLATERAL */}

          <div className="amount-section lend-withdraw-section">

            <div className="amount-label-row">

              <label htmlFor="lend-withdraw-input">
                Amount to Withdraw
              </label>

              <span>
                Withdrawable: {formattedWithdrawableAmount}
              </span>

            </div>

            <div className="amount-input">

              <input
                id="lend-withdraw-input"
                type="number"
                placeholder="0.00"
                min="0"
                step="0.000001"
                value={withdrawAmount}
                onChange={handleWithdrawAmountChange}
                disabled={
                  !showLiveData ||
                  loading ||
                  isLoadingPosition ||
                  suppliedWei <= 0n
                }
              />

              <div className="lend-input-controls">
                <span className="lend-token-pill">
                  <span>Ξ</span>
                  ETH
                </span>

                <button
                  type="button"
                  className="asset-selector"
                  onClick={handleWithdrawMax}
                  disabled={
                    !showLiveData ||
                    loading ||
                    isLoadingPosition ||
                    withdrawableWei <= 0n
                  }
                >
                  MAX
                </button>
              </div>

            </div>

            <button
              type="button"
              className="lend-submit-btn lend-withdraw-btn"
              onClick={handleWithdraw}
              disabled={
                !showLiveData ||
                loading ||
                isLoadingPosition ||
                suppliedWei <= 0n
              }
            >
              {loading && pendingAction === 'withdraw'
                ? 'Processing...'
                : !walletAddress
                  ? 'Connect Wallet to Withdraw'
                  : !isSepolia
                    ? 'Switch to Sepolia'
                    : suppliedWei <= 0n
                      ? 'No Collateral to Withdraw'
                      : 'Withdraw ETH'}
            </button>

          </div>


          {/* LENDING INFORMATION */}

          <div className="lend-info-grid">


            <div className="lend-info-card">

              <span>
                Borrow Interest Rate
              </span>

              <strong>
                {formattedInterestRate}
              </strong>

            </div>


            <div className="lend-info-card">

              <span>
                Collateral Value (USD)
              </span>

              <strong>
                {formattedCollateralUsd}
              </strong>

            </div>


            <div className="lend-info-card">

              <span>
                Your Supplied ETH
              </span>

              <strong>
                {formattedSuppliedAmount}
              </strong>

            </div>


          </div>


          {/* CONNECTED ADDRESS */}

          {walletAddress && (

            <p className="transaction-note">
              {isSepolia
                ? `Connected on Sepolia: ${walletAddress.slice(0, 6)}...${walletAddress.slice(-4)}`
                : 'Wrong network detected. Please switch MetaMask to Sepolia.'}
            </p>

          )}


          {/* ERROR */}

          {(walletError || formError) && (

            <p className="wallet-error">
              {walletError || formError}
            </p>

          )}


          {/* TRANSACTION STATUS */}

          {statusMessage && (

            <p className="transaction-note">
              {statusMessage}
            </p>

          )}


          {/* INITIAL MESSAGE */}

          {!walletAddress &&
            !walletError &&
            !formError &&
            !statusMessage && (

              <p className="transaction-note">
                Connect your wallet before supplying or withdrawing ETH.
              </p>

            )}

        </div>


        {/* =====================================
            RIGHT SIDE
        ===================================== */}

        <div className="lend-side">


          {/* YOUR POSITION */}

          <div className="lend-side-panel">

            <div className="side-panel-header">

              <div>

                <p className="panel-eyebrow">
                  YOUR POSITION
                </p>

                <h3>
                  Lending Position
                </h3>

              </div>


              <span className="position-status">

                {!walletAddress
                  ? 'INACTIVE'
                  : !isSepolia
                    ? 'WRONG NETWORK'
                    : isLoadingPosition
                      ? 'LOADING'
                      : suppliedWei > 0n || currentDebtNumber > 0
                        ? 'ACTIVE'
                        : 'CONNECTED'}

              </span>

            </div>


            <div className="lend-position">


              <div className="lend-position-row">

                <span>
                  Supplied Collateral
                </span>

                <strong>
                  {formattedSuppliedAmount}
                </strong>

              </div>


              <div className="lend-position-row">

                <span>
                  Collateral Value
                </span>

                <strong>
                  {formattedCollateralUsd}
                </strong>

              </div>


              <div className="lend-position-row">

                <span>
                  Withdrawable ETH
                </span>

                <strong>
                  {formattedWithdrawableAmount}
                </strong>

              </div>


              <div className="lend-position-row">

                <span>
                  Borrowed (Debt)
                </span>

                <strong>
                  {formattedCurrentDebt}
                </strong>

              </div>


              <div className="lend-position-row">

                <span>
                  Interest Rate
                </span>

                <strong>
                  {formattedInterestRate}
                </strong>

              </div>


              <div className="lend-position-row">

                <span>
                  Maximum LTV
                </span>

                <strong>
                  {formattedMaxLtv}
                </strong>

              </div>


            </div>

            {showLiveData && suppliedWei > 0n && (
              <div className="lend-side-actions">
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => navigate('/borrow')}
                >
                  Borrow USDC
                </button>

                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => navigate('/portfolio')}
                >
                  Portfolio
                </button>
              </div>
            )}

          </div>


          {/* HOW IT WORKS */}

          <div className="lend-side-panel">

            <div className="side-panel-header">

              <div>

                <p className="panel-eyebrow">
                  HOW IT WORKS
                </p>

                <h3>
                  Lending Process
                </h3>

              </div>

            </div>


            <div className="lending-steps">


              <div className="lending-step">

                <div className="step-number">
                  01
                </div>

                <div>

                  <strong>
                    Connect Wallet
                  </strong>

                  <p>
                    Connect MetaMask on the Ethereum Sepolia network.
                  </p>

                </div>

              </div>


              <div className="lending-step">

                <div className="step-number">
                  02
                </div>

                <div>

                  <strong>
                    Deposit ETH Collateral
                  </strong>

                  <p>
                    Verify your Transaction PIN and supply ETH directly to LendingPool.
                  </p>

                </div>

              </div>


              <div className="lending-step">

                <div className="step-number">
                  03
                </div>

                <div>

                  <strong>
                    Borrow or Withdraw
                  </strong>

                  <p>
                    Borrow up to {maxLtv || '70'}% LTV in USDC or withdraw unlocked ETH anytime.
                  </p>

                </div>

              </div>


            </div>

          </div>


        </div>

      </div>


      {/* =====================================
          PROTOCOL NOTE
      ===================================== */}

      <div className="lend-protocol-note">

        <div className="lend-protocol-icon">
          ◆
        </div>

        <div>

          <strong>
            Powered by DeFiLend
          </strong>

          <p>
            Your collateral, current debt, withdrawable limit and contract rates
            are retrieved live from the deployed LendingPool smart contract.
          </p>

        </div>

      </div>


      {/* Transaction PIN Verification Modal */}
      <TransactionPinModal
        isOpen={pinModalOpen}
        action={pendingAction || 'deposit'}
        actionTitle={
          pendingAction === 'withdraw'
            ? 'Withdraw Collateral (ETH)'
            : 'Deposit Collateral (ETH)'
        }
        onSuccess={() => {
          const actionToExecute = pendingAction
          setPinModalOpen(false)
          setPendingAction(null)
          if (actionToExecute === 'withdraw') {
            executeWithdraw()
          } else {
            executeSupply()
          }
        }}
        onClose={() => {
          setPinModalOpen(false)
          setPendingAction(null)
        }}
      />
    </div>

  )

}


export default Lend