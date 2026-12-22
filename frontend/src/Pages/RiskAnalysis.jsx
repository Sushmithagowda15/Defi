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
import { useRisk } from '../context/RiskContext'

import {
  LENDING_POOL_ADDRESS,
  LENDING_POOL_ABI,
} from '../utils/contracts'

import { predictRisk } from '../utils/riskApi'

const SEPOLIA_CHAIN_ID = 11155111n

function getHealthFactorMeta(healthFactor) {
  if (healthFactor === null) {
    return {
      label: 'No Debt',
      tone: 'neutral',
      note: 'No outstanding borrowing · No liquidation risk',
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
      note: 'At Risk · Close to 1.0 liquidation threshold',
    }
  }

  return {
    label: 'Liquidation Risk',
    tone: 'danger',
    note: 'Liquidation Risk (contract liquidates at HF < 1.0)',
  }
}

function getAiTone(riskLevel) {
  const normalized = String(riskLevel || '').toLowerCase()
  if (normalized.includes('high')) return 'danger'
  if (normalized.includes('medium') || normalized.includes('moderate')) {
    return 'warning'
  }
  if (normalized.includes('low')) return 'safe'
  return 'neutral'
}

function RiskAnalysis() {
  const navigate = useNavigate()
  const {
    walletAddress,
    walletError,
    isSepolia,
    connectWallet,
  } = useWallet()
  const { setRiskData } = useRisk()

  const [collateral, setCollateral] = useState(0)
  const [principalBorrowed, setPrincipalBorrowed] = useState(0)
  const [borrowed, setBorrowed] = useState(0)
  const [collateralUSD, setCollateralUSD] = useState(0)
  const [maxBorrow, setMaxBorrow] = useState(0)
  const [availableBorrow, setAvailableBorrow] = useState(0)

  const [ltv, setLtv] = useState(null)
  const [collateralRatio, setCollateralRatio] = useState(null)
  const [healthFactor, setHealthFactor] = useState(null)

  const [maxLtvContract, setMaxLtvContract] = useState(70)
  const [interestRateContract, setInterestRateContract] = useState(10)
  const [liquidationBonusContract, setLiquidationBonusContract] = useState(5)

  const [loanDuration, setLoanDuration] = useState(0)
  const [interestUSDC, setInterestUSDC] = useState(0)

  const [riskScore, setRiskScore] = useState(null)
  const [riskLevel, setRiskLevel] = useState('Awaiting Analysis')
  const [probabilities, setProbabilities] = useState({
    low: null,
    medium: null,
    high: null,
  })
  const [riskFactors, setRiskFactors] = useState([])
  const [recommendation, setRecommendation] = useState('')
  const [aiUnavailable, setAiUnavailable] = useState(false)

  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [statusMessage, setStatusMessage] = useState('')
  const [refreshTick, setRefreshTick] = useState(0)

  const requestIdRef = useRef(0)

  const resetAnalysisState = useCallback(() => {
    setRiskData(null)
    setCollateral(0)
    setPrincipalBorrowed(0)
    setBorrowed(0)
    setCollateralUSD(0)
    setMaxBorrow(0)
    setAvailableBorrow(0)
    setLtv(null)
    setCollateralRatio(null)
    setHealthFactor(null)
    setLoanDuration(0)
    setInterestUSDC(0)
    setRiskScore(null)
    setRiskLevel('Awaiting Analysis')
    setProbabilities({
      low: null,
      medium: null,
      high: null,
    })
    setRiskFactors([])
    setRecommendation('')
    setAiUnavailable(false)
  }, [setRiskData])

  const formatNumber = (value, decimals = 2) => {
    if (
      value === null ||
      value === undefined ||
      Number.isNaN(value) ||
      !Number.isFinite(value)
    ) {
      return '--'
    }

    return Number(value).toFixed(decimals)
  }

  // =========================================
  // Load blockchain + AI risk data
  // =========================================

  const loadRiskData = useCallback(
    async (address, requestId) => {
      const isCurrent = () => requestId === requestIdRef.current

      if (!window.ethereum || !address) {
        return
      }

      const provider = new BrowserProvider(window.ethereum)
      const network = await provider.getNetwork()

      if (!isCurrent()) return

      if (network.chainId !== SEPOLIA_CHAIN_ID) {
        resetAnalysisState()
        setLoadError('')
        return
      }

      const lendingPool = new Contract(
        LENDING_POOL_ADDRESS,
        LENDING_POOL_ABI,
        provider
      )

      setStatusMessage('Loading live position from Sepolia LendingPool...')

      const [
        loan,
        currentDebtRaw,
        collateralValueRaw,
        maxBorrowRaw,
        healthFactorRaw,
        rawMaxLtv,
        rawInterestRate,
        rawLiquidationBonus,
      ] = await Promise.all([
        lendingPool.loans(address),
        lendingPool.getCurrentDebt(address),
        lendingPool.getCollateralValue(address),
        lendingPool.getMaxBorrowAmount(address),
        lendingPool.getHealthFactor(address),
        lendingPool.MAX_LTV(),
        lendingPool.INTEREST_RATE(),
        lendingPool.LIQUIDATION_BONUS(),
      ])

      if (!isCurrent()) return

      // LendingPool.sol units:
      // - ETH collateral, USD collateral value, Health Factor: 18 decimals
      // - USDC principal, current debt, max borrow: 6 decimals
      // - MAX_LTV (70), INTEREST_RATE (10), LIQUIDATION_BONUS (5): whole percentages
      const collateralAmount = Number(
        formatEther(loan.collateralAmount ?? loan[0] ?? 0n)
      )
      const principalAmount = Number(
        formatUnits(loan.borrowedAmount ?? loan[1] ?? 0n, 6)
      )
      const startTimeRaw = loan.startTime ?? loan[2] ?? 0n

      const currentDebt = Number(formatUnits(currentDebtRaw, 6))
      const collateralValue = Number(formatUnits(collateralValueRaw, 18))
      const maxBorrowCap = Number(formatUnits(maxBorrowRaw, 6))
      const remainingBorrowCap = Math.max(0, maxBorrowCap - currentDebt)

      const parsedHealthFactor =
        healthFactorRaw === MaxUint256 || healthFactorRaw >= MaxUint256
          ? null
          : Number(formatUnits(healthFactorRaw, 18))

      const contractMaxLtv = Number(rawMaxLtv) || 70
      const contractInterest = Number(rawInterestRate) || 10
      const contractLiqBonus = Number(rawLiquidationBonus) || 5

      const currentLTV =
        collateralValue > 0 ? (currentDebt / collateralValue) * 100 : 0

      const currentCollateralRatio =
        currentDebt > 0 && collateralValue > 0
          ? (collateralValue / currentDebt) * 100
          : null

      let durationDays = 0
      if (startTimeRaw && Number(startTimeRaw) > 0) {
        const startTimestamp = Number(startTimeRaw)
        const nowSeconds = Math.floor(Date.now() / 1000)
        durationDays = Math.max(0, (nowSeconds - startTimestamp) / 86400)
      }

      const interest = Math.max(0, currentDebt - principalAmount)

      setCollateral(collateralAmount)
      setPrincipalBorrowed(principalAmount)
      setBorrowed(currentDebt)
      setCollateralUSD(collateralValue)
      setMaxBorrow(maxBorrowCap)
      setAvailableBorrow(remainingBorrowCap)
      setHealthFactor(parsedHealthFactor)
      setMaxLtvContract(contractMaxLtv)
      setInterestRateContract(contractInterest)
      setLiquidationBonusContract(contractLiqBonus)
      setLtv(currentLTV)
      setCollateralRatio(currentCollateralRatio)
      setLoanDuration(durationDays)
      setInterestUSDC(interest)
      setLoadError('')

      // No active debt -> clear AI prediction & report zero liquidation risk
      if (collateralAmount <= 0 || currentDebt <= 0) {
        setRiskData(null)
        setRiskScore(null)
        setAiUnavailable(false)
        setRiskLevel(collateralAmount > 0 ? 'No Debt' : 'No Position')
        setProbabilities({ low: null, medium: null, high: null })
        setRiskFactors([])
        setRecommendation(
          collateralAmount > 0
            ? 'ETH collateral is supplied with zero debt. There is currently no borrowing-related liquidation risk.'
            : 'Supply ETH collateral and borrow USDC to create a lending position for AI risk analysis.'
        )
        setStatusMessage(
          'On-chain position loaded. No active borrowing position requires AI risk scoring.'
        )
        return
      }

      // Active debt + collateral -> run AI risk prediction independently
      const ethPriceUSD =
        collateralAmount > 0 ? collateralValue / collateralAmount : 0

      setStatusMessage('On-chain data loaded. Running AI risk analysis...')

      try {
        const aiResult = await predictRisk({
          collateral_eth: collateralAmount,
          eth_price_usd: ethPriceUSD,
          collateral_usd: collateralValue,
          borrowed_usdc: principalAmount,
          ltv: currentLTV / 100,
          loan_duration_days: durationDays,
          interest_usdc: interest,
          current_debt_usdc: currentDebt,
          max_borrow_usdc: maxBorrowCap,
          health_factor:
            parsedHealthFactor !== null &&
            Number.isFinite(parsedHealthFactor)
              ? parsedHealthFactor
              : 10,
        })

        if (!isCurrent()) return

        setRiskLevel(aiResult.risk_level)
        setRiskScore(aiResult.risk_score)
        setProbabilities(
          aiResult.probabilities || { low: 0, medium: 0, high: 0 }
        )
        setRiskFactors(aiResult.risk_factors || [])
        setRecommendation(aiResult.recommendation || '')
        setAiUnavailable(false)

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
          collateralETH: collateralAmount,
          collateralUSD: collateralValue,
          principalBorrowedUSDC: principalAmount,
          currentDebtUSDC: currentDebt,
          interestUSDC: interest,
          ltvPercent: currentLTV,
          healthFactor: parsedHealthFactor ?? Infinity,
          loanDurationDays: durationDays,
        })

        setStatusMessage('On-chain & AI risk analysis updated successfully.')
      } catch (aiError) {
        console.error('AI Risk service error:', aiError)

        if (!isCurrent()) return

        setRiskData(null)
        setRiskScore(null)
        setRiskLevel('AI Service Offline')
        setProbabilities({ low: null, medium: null, high: null })
        setRiskFactors([])
        setRecommendation('')
        setAiUnavailable(true)
        setStatusMessage(
          'AI risk service is offline. Showing live Sepolia smart-contract risk metrics.'
        )
      }
    },
    [resetAnalysisState, setRiskData]
  )

  useEffect(() => {
    const requestId = ++requestIdRef.current

    if (!walletAddress || !isSepolia) {
      resetAnalysisState()
      setLoadError('')
      setStatusMessage('')
      setLoading(false)
      return () => {
        requestIdRef.current += 1
      }
    }

    const runAnalysis = async () => {
      try {
        setLoading(true)
        setLoadError('')
        await loadRiskData(walletAddress, requestId)
      } catch (error) {
        console.error('Risk analysis error:', error)

        if (requestId === requestIdRef.current) {
          resetAnalysisState()
          setLoadError(
            error?.shortMessage ||
              error?.reason ||
              error?.message ||
              'Failed to load risk analysis from Sepolia.'
          )
          setStatusMessage('')
        }
      } finally {
        if (requestId === requestIdRef.current) {
          setLoading(false)
        }
      }
    }

    runAnalysis()

    return () => {
      requestIdRef.current += 1
    }
  }, [
    walletAddress,
    isSepolia,
    refreshTick,
    loadRiskData,
    resetAnalysisState,
  ])

  const showLiveData = Boolean(
    walletAddress && isSepolia && !loadError
  )

  const hfMeta = getHealthFactorMeta(healthFactor)
  const aiTone = riskScore !== null ? getAiTone(riskLevel) : hfMeta.tone

  const riskProgressPercent =
    riskScore !== null
      ? Math.min(Math.max(Number(riskScore), 0), 100)
      : 0

  const healthProgressPercent =
    !showLiveData || healthFactor === null
      ? 0
      : Math.min(Math.max((healthFactor / 2) * 100, 0), 100)

  const ltvUtilizationPercent =
    showLiveData && maxLtvContract > 0 && ltv !== null
      ? Math.min(100, Math.max(0, (ltv / maxLtvContract) * 100))
      : 0

  const debtToCollateralBarPercent =
    showLiveData && collateralUSD > 0
      ? Math.min(100, Math.max(0, (borrowed / collateralUSD) * 100))
      : 0

  // Dynamic guidance derived strictly from contract state (used directly when AI is offline or no debt)
  const buildDynamicGuidance = () => {
    if (!walletAddress) {
      return {
        headline: 'Connect your wallet to analyze lending risk.',
        detail:
          'Risk metrics, Health Factor, LTV utilization, and AI predictions require a Sepolia wallet connection.',
      }
    }

    if (!isSepolia) {
      return {
        headline: 'Switch MetaMask to Ethereum Sepolia.',
        detail:
          'Smart-contract risk metrics are read exclusively from the Sepolia LendingPool deployment.',
      }
    }

    if (loadError) {
      return {
        headline: 'Unable to evaluate lending risk right now.',
        detail: loadError,
      }
    }

    if (loading) {
      return {
        headline: 'Evaluating your Sepolia position...',
        detail:
          'Reading collateral, current debt, borrowing capacity, and running risk models.',
      }
    }

    if (collateral <= 0) {
      return {
        headline: 'No ETH collateral supplied yet.',
        detail:
          'Supply ETH on the Lend page to establish borrowing capacity at 70% LTV.',
      }
    }

    if (borrowed <= 0 || healthFactor === null) {
      return {
        headline: 'Zero Debt — No Liquidation Risk',
        detail: `You have $${formatNumber(
          collateralUSD,
          2
        )} in ETH collateral with no outstanding USDC debt (${formatNumber(
          maxBorrow,
          2
        )} USDC available borrowing capacity).`,
      }
    }

    if (recommendation) {
      return {
        headline: recommendation,
        detail:
          'Generated by the AI risk engine alongside live Sepolia Health Factor and LTV thresholds.',
      }
    }

    if (healthFactor <= 1.0) {
      return {
        headline:
          'Urgent: Your position is at Liquidation Risk (HF ≤ 1.0).',
        detail: `Your current debt ($${formatNumber(
          borrowed,
          2
        )} USDC) is at or above the contract maximum borrowing threshold ($${formatNumber(
          maxBorrow,
          2
        )} USDC at ${maxLtvContract}% LTV). Repay USDC or deposit more ETH collateral immediately.`,
      }
    }

    if (healthFactor <= 1.5 || (ltv !== null && ltv >= maxLtvContract * 0.8)) {
      return {
        headline:
          'Caution: Elevated LTV — consider repaying debt or adding ETH.',
        detail: `Your Health Factor is ${healthFactor.toFixed(
          2
        )} and current LTV is ${formatNumber(
          ltv,
          2
        )}% out of ${maxLtvContract}% max. Additional interest or an ETH price decline could push HF below 1.0.`,
      }
    }

    return {
      headline:
        'Position Healthy — maintain collateral buffer above liquidation rules.',
      detail: `Your Health Factor is ${healthFactor.toFixed(
        2
      )} with ${formatNumber(
        availableBorrow,
        2
      )} USDC remaining capacity below the ${maxLtvContract}% LTV cap.`,
    }
  }

  const guidance = buildDynamicGuidance()

  const handleWalletAction = async () => {
    try {
      await connectWallet()
    } catch (error) {
      console.error('Wallet connection error:', error)
    }
  }

  return (
    <div className="risk-page">

      {/* =====================================
          PAGE HEADER
          ===================================== */}

      <div className="risk-page-header">

        <div>

          <p className="eyebrow">
            AI ANALYTICS
          </p>

          <h1>
            Risk Analysis
          </h1>

          <p className="subtitle">
            Monitor collateral health, LTV utilization, borrowing capacity,
            and AI lending risk assessment.
          </p>

        </div>

        <div className="risk-header-controls">
          <div className="risk-engine-status">
            <span
              className={`risk-status-dot ${
                !walletAddress || !isSepolia
                  ? 'risk-status-dot--neutral'
                  : aiUnavailable
                    ? 'risk-status-dot--warning'
                    : ''
              }`}
            ></span>

            <span>
              {!walletAddress
                ? 'Wallet Disconnected'
                : !isSepolia
                  ? 'Wrong Network'
                  : loading
                    ? 'Analyzing...'
                    : aiUnavailable
                      ? 'Contract Live · AI Offline'
                      : riskScore !== null
                        ? 'AI Analysis Active'
                        : 'Protocol Engine Ready'}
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


      {loadError && (
        <div className="risk-feedback-banner risk-feedback-banner--error">
          <span>{loadError}</span>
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


      {loading && walletAddress && isSepolia && (
        <div className="risk-feedback-banner risk-feedback-banner--loading">
          <span>
            {statusMessage || 'Loading on-chain metrics and running risk analysis...'}
          </span>
        </div>
      )}


      {/* =====================================
          WALLET STATUS
          ===================================== */}

      {walletAddress && (
        <div className="risk-wallet-status">
          <span>
            {isSepolia
              ? 'Sepolia Connected Wallet'
              : 'Connected Wallet (Wrong Network)'}
          </span>

          <strong>
            {walletAddress.slice(0, 6)}...{walletAddress.slice(-4)}
          </strong>
        </div>
      )}


      {/* =====================================
          RISK OVERVIEW
          ===================================== */}

      <section className="risk-overview-grid">

        {/* Overall Risk */}
        <div className="risk-main-card">

          <div className="risk-card-header">

            <div>
              <p className="risk-card-label">
                AI RISK ASSESSMENT
              </p>

              <h2>
                Risk Score
              </h2>
            </div>

            <div className={`risk-score-badge risk-score-badge--${aiTone}`}>
              {loading && walletAddress && isSepolia
                ? '...'
                : riskScore !== null
                  ? formatNumber(riskScore, 0)
                  : '--'}
            </div>

          </div>

          <div className="risk-score-area">

            <div
              className={`risk-circle risk-circle--${aiTone}`}
              style={{
                '--risk-deg': `${(riskProgressPercent / 100) * 360}deg`,
              }}
            >
              <div>
                <strong>
                  {loading && walletAddress && isSepolia
                    ? '...'
                    : riskScore !== null
                      ? formatNumber(riskScore, 0)
                      : '--'}
                </strong>

                <span>
                  {riskScore !== null
                    ? '/ 100 Score'
                    : aiUnavailable
                      ? 'AI Offline'
                      : healthFactor === null && showLiveData
                        ? 'No Debt'
                        : '/ 100'}
                </span>
              </div>
            </div>

            <div className="risk-summary">

              <span className="risk-level-label">
                CURRENT RISK CLASSIFICATION
              </span>

              <h3>
                {!walletAddress
                  ? 'Wallet Not Connected'
                  : !isSepolia
                    ? 'Switch to Sepolia'
                    : loadError
                      ? 'Data Unavailable'
                      : loading
                        ? 'Analyzing...'
                        : riskScore !== null
                          ? riskLevel
                          : healthFactor === null
                            ? collateral > 0
                              ? 'No Debt · Safe'
                              : 'No Active Position'
                            : `${hfMeta.label} (Protocol)`}
              </h3>

              <p>
                {!walletAddress
                  ? 'Connect your Sepolia wallet to evaluate collateral health and AI lending risk.'
                  : !isSepolia
                    ? 'Wrong network detected. Switch MetaMask to Sepolia to analyze your position.'
                    : loadError
                      ? 'Contract data could not be loaded. Click Retry above.'
                      : loading
                        ? 'Evaluating blockchain balances, LTV, duration, and Health Factor...'
                        : riskScore !== null
                          ? 'Score estimated by the Random Forest model from your live collateral, debt, LTV, duration, and Health Factor.'
                          : aiUnavailable
                            ? 'AI risk service (:8002) is offline. Protocol Health Factor and LTV bars remain live below.'
                            : recommendation || 'No active borrowing position requires AI risk scoring.'}
              </p>

            </div>

          </div>

        </div>


        {/* Health Factor Card */}
        <div className="risk-stat-card">

          <div className="risk-stat-top">

            <div>
              <p className="risk-card-label">
                HEALTH FACTOR
              </p>

              <h3>
                {!showLiveData
                  ? '--'
                  : loading
                    ? 'Loading...'
                    : healthFactor === null
                      ? 'No Debt'
                      : healthFactor.toFixed(2)}
              </h3>
            </div>

            <div className="risk-stat-icon">
              ♥
            </div>

          </div>

          {showLiveData && !loading && (
            <div className="risk-hf-pill-row">
              <span className={`risk-hf-badge risk-hf-badge--${hfMeta.tone}`}>
                {hfMeta.label}
              </span>
            </div>
          )}

          <div className="risk-progress">
            <div
              className={`risk-progress-fill risk-progress-fill--${hfMeta.tone}`}
              style={{
                width: `${healthProgressPercent}%`,
              }}
            ></div>
          </div>

          <p className="risk-stat-description">
            {!walletAddress
              ? 'Connect your wallet to read your protocol Health Factor.'
              : !isSepolia
                ? 'Switch MetaMask to Sepolia to view live Health Factor.'
                : loadError
                  ? 'Unavailable due to RPC error.'
                  : hfMeta.note}
          </p>

        </div>


        {/* LTV Utilization Card */}
        <div className="risk-stat-card">

          <div className="risk-stat-top">

            <div>
              <p className="risk-card-label">
                LTV UTILIZATION
              </p>

              <h3>
                {!showLiveData || ltv === null
                  ? '-- %'
                  : loading
                    ? 'Loading...'
                    : `${ltv.toFixed(2)}%`}
              </h3>
            </div>

            <div className="risk-stat-icon">
              %
            </div>

          </div>

          <div className="risk-hf-pill-row">
            <span className="risk-ltv-limit">
              {showLiveData
                ? `Max LTV: ${maxLtvContract}% · Debt Cap: $${formatNumber(maxBorrow, 2)}`
                : `Contract Limit: ${maxLtvContract}% Max LTV`}
            </span>
          </div>

          <div className="risk-progress">
            <div
              className={`risk-progress-fill ${
                ltvUtilizationPercent >= 90
                  ? 'risk-progress-fill--danger'
                  : ltvUtilizationPercent >= 70
                    ? 'risk-progress-fill--warning'
                    : 'risk-progress-fill--safe'
              }`}
              style={{
                width: `${ltvUtilizationPercent}%`,
              }}
            ></div>
          </div>

          <p className="risk-stat-description">
            {showLiveData
              ? `${availableBorrow.toFixed(2)} USDC available borrowing capacity remaining before ${maxLtvContract}% limit.`
              : `Shows how close your debt is to the smart contract ${maxLtvContract}% LTV borrowing cap.`}
          </p>

        </div>

      </section>


      {/* =====================================
          COLLATERAL VS DEBT VISUALIZATION
          ===================================== */}

      <section className="risk-section">

        <div className="risk-section-header">
          <div>
            <p className="risk-card-label">
              RISK VISUALIZATION
            </p>

            <h2>
              Collateral Coverage &amp; Liquidation Buffer
            </h2>
          </div>

          <span className="risk-analysis-badge">
            {showLiveData
              ? `LIQUIDATION BELOW HF 1.0 · +${liquidationBonusContract}% BONUS`
              : 'CONTRACT RULES'}
          </span>
        </div>

        <div className="risk-visual-bars">

          {/* Bar 1: Collateral vs Debt */}
          <div className="risk-visual-card">
            <div className="risk-visual-top">
              <span>Collateral Value vs. Current Debt</span>
              <strong>
                {showLiveData
                  ? `$${formatNumber(collateralUSD, 2)} USD vs. ${formatNumber(
                      borrowed,
                      4
                    )} USDC`
                  : '--'}
              </strong>
            </div>

            <div className="risk-compare-track">
              <div
                className="risk-compare-threshold"
                style={{ left: `${maxLtvContract}%` }}
                title={`${maxLtvContract}% Max LTV / Liquidation boundary`}
              ></div>
              <div
                className={`risk-compare-fill risk-progress-fill--${hfMeta.tone}`}
                style={{ width: `${debtToCollateralBarPercent}%` }}
              ></div>
            </div>

            <div className="risk-visual-legend">
              <span>0% Debt</span>
              <span>
                {maxLtvContract}% LTV Cap (${formatNumber(maxBorrow, 2)} Max Borrow)
              </span>
              <span>100% Collateral</span>
            </div>
          </div>

          {/* Bar 2: Health Factor Scale */}
          <div className="risk-visual-card">
            <div className="risk-visual-top">
              <span>Health Factor Safety Scale (Liquidation Threshold: HF &lt; 1.0)</span>
              <strong>
                {!showLiveData
                  ? '--'
                  : healthFactor === null
                    ? 'No Debt (Safe)'
                    : `${healthFactor.toFixed(2)} · ${hfMeta.label}`}
              </strong>
            </div>

            <div className="risk-compare-track">
              <div
                className="risk-compare-threshold"
                style={{ left: '50%' }}
                title="HF = 1.0 Liquidation Boundary"
              ></div>
              <div
                className={`risk-compare-fill risk-progress-fill--${hfMeta.tone}`}
                style={{ width: `${healthProgressPercent}%` }}
              ></div>
            </div>

            <div className="risk-visual-legend">
              <span>0.0 (Liquidated)</span>
              <span>1.0 Liquidation Cutoff</span>
              <span>2.0+ Very Healthy</span>
            </div>
          </div>

        </div>

      </section>


      {/* =====================================
          POSITION ANALYSIS
          ===================================== */}

      <section className="risk-section">

        <div className="risk-section-header">

          <div>
            <p className="risk-card-label">
              POSITION ANALYSIS
            </p>

            <h2>
              Your Lending Position Metrics
            </h2>
          </div>

          <span className="risk-analysis-badge">
            {!walletAddress
              ? 'CONNECT WALLET'
              : !isSepolia
                ? 'WRONG NETWORK'
                : loading
                  ? 'LOADING...'
                  : riskScore !== null
                    ? 'AI ANALYSIS COMPLETE'
                    : borrowed > 0
                      ? 'PROTOCOL METRICS'
                      : 'NO ACTIVE BORROWING'}
          </span>

        </div>

        <div className="position-analysis-grid">

          <div className="analysis-stat">
            <span>Deposited Collateral</span>
            <strong>
              {showLiveData ? `${formatNumber(collateral, 6)} ETH` : '-- ETH'}
            </strong>
            <small>ETH collateral in LendingPool</small>
          </div>

          <div className="analysis-stat">
            <span>Collateral Value</span>
            <strong>
              {showLiveData ? `$${formatNumber(collateralUSD, 2)}` : '--'}
            </strong>
            <small>Contract USD value (18 decimals)</small>
          </div>

          <div className="analysis-stat">
            <span>Principal Borrowed</span>
            <strong>
              {showLiveData
                ? `${formatNumber(principalBorrowed, 4)} USDC`
                : '-- USDC'}
            </strong>
            <small>Original borrowed USDC principal</small>
          </div>

          <div className="analysis-stat">
            <span>Current Debt</span>
            <strong>
              {showLiveData
                ? `${formatNumber(borrowed, 4)} USDC`
                : '-- USDC'}
            </strong>
            <small>
              Includes {formatNumber(interestUSDC, 6)} USDC accrued interest
            </small>
          </div>

          <div className="analysis-stat">
            <span>Max Borrowing Capacity</span>
            <strong>
              {showLiveData
                ? `${formatNumber(maxBorrow, 2)} USDC`
                : '-- USDC'}
            </strong>
            <small>Total capacity at {maxLtvContract}% MAX LTV</small>
          </div>

          <div className="analysis-stat">
            <span>Available to Borrow</span>
            <strong>
              {showLiveData
                ? `${formatNumber(availableBorrow, 2)} USDC`
                : '-- USDC'}
            </strong>
            <small>Remaining borrowing headroom</small>
          </div>

          <div className="analysis-stat">
            <span>Current LTV / Collateral Ratio</span>
            <strong>
              {showLiveData && ltv !== null
                ? `${ltv < 0.01 && borrowed > 0 ? '<0.01' : formatNumber(ltv, 2)}%`
                : '-- %'}
            </strong>
            <small>
              {showLiveData && collateralRatio !== null
                ? `Collateral ratio: ${
                    collateralRatio > 1000
                      ? `${(collateralRatio / 100).toFixed(0)}×`
                      : `${formatNumber(collateralRatio, 1)}%`
                  }`
                : 'No active debt ratio'}
            </small>
          </div>

          <div className="analysis-stat">
            <span>Loan Duration &amp; Rate</span>
            <strong>
              {showLiveData
                ? `${formatNumber(loanDuration, 1)} days`
                : '--'}
            </strong>
            <small>
              {showLiveData
                ? `Interest Rate: ${interestRateContract}% APR`
                : `Contract interest rate: ${interestRateContract}%`}
            </small>
          </div>

        </div>

      </section>


      {/* =====================================
          AI RISK PROBABILITIES
          ===================================== */}

      {riskScore !== null && (
        <section className="risk-section">

          <div className="risk-section-header">
            <div>
              <p className="risk-card-label">
                MODEL OUTPUT
              </p>

              <h2>
                AI Risk Probabilities
              </h2>
            </div>
          </div>

          <div className="risk-factors-grid">

            <div className="risk-factor-card">
              <div className="risk-factor-icon">L</div>
              <div>
                <h3>Low Risk</h3>
                <p>Model probability for the Low risk class.</p>
              </div>
              <span className="factor-status">
                {formatNumber(probabilities.low, 2)}%
              </span>
            </div>

            <div className="risk-factor-card">
              <div className="risk-factor-icon">M</div>
              <div>
                <h3>Medium Risk</h3>
                <p>Model probability for the Medium risk class.</p>
              </div>
              <span className="factor-status">
                {formatNumber(probabilities.medium, 2)}%
              </span>
            </div>

            <div className="risk-factor-card">
              <div className="risk-factor-icon">H</div>
              <div>
                <h3>High Risk</h3>
                <p>Model probability for the High risk class.</p>
              </div>
              <span className="factor-status">
                {formatNumber(probabilities.high, 2)}%
              </span>
            </div>

          </div>

        </section>
      )}


      {/* =====================================
          RISK FACTORS & PROTOCOL RULES
          ===================================== */}

      <section className="risk-section">

        <div className="risk-section-header">
          <div>
            <p className="risk-card-label">
              RISK DRIVERS
            </p>

            <h2>
              What Influences Liquidation Risk?
            </h2>
          </div>
        </div>

        <div className="risk-factors-grid">

          <div className="risk-factor-card">
            <div className="risk-factor-icon">♥</div>
            <div>
              <h3>Health Factor</h3>
              <p>
                {!showLiveData
                  ? 'Health Factor measures your max borrow capacity vs. debt.'
                  : healthFactor === null
                    ? 'Currently No Debt — liquidation cannot occur with 0 USDC debt.'
                    : `Current HF is ${healthFactor.toFixed(
                        2
                      )}. Positions liquidate strictly below 1.0.`}
              </p>
            </div>
            <span className="factor-status">
              {showLiveData ? hfMeta.label.toUpperCase() : 'PROTOCOL'}
            </span>
          </div>

          <div className="risk-factor-card">
            <div className="risk-factor-icon">%</div>
            <div>
              <h3>Loan-to-Value ({maxLtvContract}% Max)</h3>
              <p>
                {showLiveData && ltv !== null
                  ? `Current LTV is ${formatNumber(
                      ltv,
                      2
                    )}%. Exceeding ${maxLtvContract}% pushes Health Factor below 1.0.`
                  : 'Higher LTV leaves less buffer against ETH price drops.'}
              </p>
            </div>
            <span className="factor-status">ON-CHAIN</span>
          </div>

          <div className="risk-factor-card">
            <div className="risk-factor-icon">Ξ</div>
            <div>
              <h3>ETH Price Volatility</h3>
              <p>
                {collateralUSD > 0
                  ? `Your collateral value ($${formatNumber(
                      collateralUSD,
                      2
                    )}) moves with Chainlink ETH/USD price feeds.`
                  : 'Falling ETH USD prices directly reduce your collateral value and HF.'}
              </p>
            </div>
            <span className="factor-status">CHAINLINK</span>
          </div>

          <div className="risk-factor-card">
            <div className="risk-factor-icon">AI</div>
            <div>
              <h3>Random Forest Engine</h3>
              <p>
                {aiUnavailable
                  ? 'AI backend (:8002) is currently unreachable; on-chain Health Factor remains active.'
                  : 'Evaluates ETH collateral, debt, LTV, loan duration, and Health Factor.'}
              </p>
            </div>
            <span className="factor-status">
              {aiUnavailable
                ? 'OFFLINE'
                : riskScore !== null
                  ? 'ACTIVE'
                  : 'READY'}
            </span>
          </div>

          {riskFactors.map((factor, index) => (
            <div
              className="risk-factor-card"
              key={`${factor}-${index}`}
            >
              <div className="risk-factor-icon">!</div>
              <div>
                <h3>AI Risk Signal</h3>
                <p>{factor}</p>
              </div>
              <span className="factor-status">AI</span>
            </div>
          ))}

        </div>

      </section>


      {/* =====================================
          DYNAMIC RECOMMENDATION
          ===================================== */}

      <section className={`risk-recommendation risk-recommendation--${hfMeta.tone}`}>

        <div className="recommendation-icon">
          ◆
        </div>

        <div>
          <p className="risk-card-label">
            RISK GUIDANCE &amp; ACTIONS
          </p>

          <h3>{guidance.headline}</h3>

          <p>{guidance.detail}</p>
        </div>

        <div className="risk-recommendation-actions">
          {showLiveData && borrowed > 0 && (
            <button
              type="button"
              className="wallet-btn"
              onClick={() => navigate('/repay')}
            >
              Repay USDC
            </button>
          )}

          {showLiveData && (
            <button
              type="button"
              className="secondary-btn"
              onClick={() => navigate('/lend')}
            >
              {collateral > 0 ? 'Add Collateral' : 'Supply ETH'}
            </button>
          )}

          {showLiveData && collateral > 0 && availableBorrow > 0 && (
            <button
              type="button"
              className="secondary-btn"
              onClick={() => navigate('/borrow')}
            >
              Borrow USDC
            </button>
          )}
        </div>

      </section>


      {/* =====================================
          ERROR / STATUS
          ===================================== */}

      {walletError && (
        <p className="wallet-error">
          {walletError}
        </p>
      )}

      {statusMessage && !loading && (
        <p className="transaction-note">
          {statusMessage}
        </p>
      )}

    </div>
  )
}

export default RiskAnalysis
