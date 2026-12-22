import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  JsonRpcProvider,
  formatEther,
  formatUnits,
  id,
} from 'ethers'

import { useWallet } from '../context/WalletContext'
import { LENDING_POOL_ADDRESS } from '../utils/contracts'

const SEPOLIA_RPC_URL = 'https://sepolia.gateway.tenderly.co'
const SEPOLIA_CHAIN_ID = 11155111
const SEPOLIA_ETHERSCAN_TX_URL = 'https://sepolia.etherscan.io/tx/'

const CURRENT_LENDING_POOL = LENDING_POOL_ADDRESS
const OLD_LENDING_POOL = '0xf49D97Eb1fa32aFA40A9d8Bf717E258573bF76F0'

// Event signatures (indexed/non-indexed modifiers do not change topic hashes)
const TOPIC_COLLATERAL_DEPOSITED = id('CollateralDeposited(address,uint256)')
const TOPIC_COLLATERAL_WITHDRAWN = id('CollateralWithdrawn(address,uint256)')
const TOPIC_BORROWED = id('Borrowed(address,uint256)')
const TOPIC_REPAID = id('Repaid(address,uint256)')
const TOPIC_LIQUIDATED = id('Liquidated(address,address,uint256,uint256)')

const EVENT_TOPICS = [
  TOPIC_COLLATERAL_DEPOSITED,
  TOPIC_COLLATERAL_WITHDRAWN,
  TOPIC_BORROWED,
  TOPIC_REPAID,
  TOPIC_LIQUIDATED,
]

const CHUNK_SIZE = 1000
const CHUNK_BATCH_SIZE = 6

function topicToAddress(topic) {
  if (!topic) return ''
  return `0x${topic.slice(-40)}`.toLowerCase()
}

function hexToBigInt(value) {
  if (!value) return 0n
  return BigInt(value)
}

function readDataWord(data, index = 0) {
  if (!data) return 0n
  const start = 2 + index * 64
  const end = start + 64
  const word = data.slice(start, end)
  if (!word) return 0n
  return BigInt(`0x${word}`)
}

function isValidTxHash(hash) {
  return /^0x[a-fA-F0-9]{64}$/.test(String(hash || ''))
}

function getTypeTone(type) {
  switch (type) {
    case 'Deposit':
      return 'supply'
    case 'Withdraw':
      return 'withdraw'
    case 'Borrow':
      return 'borrow'
    case 'Repay':
      return 'repay'
    case 'Liquidation':
      return 'liquidation'
    default:
      return 'neutral'
  }
}

async function getBlockMeta(provider, blockNumber, cache) {
  if (cache.has(blockNumber)) {
    return cache.get(blockNumber)
  }

  try {
    const block = await provider.getBlock(blockNumber)
    if (!block) {
      return { date: '--', timestamp: 0 }
    }

    const timestampMs = Number(block.timestamp) * 1000
    const meta = {
      date: new Date(timestampMs).toLocaleString(),
      timestamp: timestampMs,
    }
    cache.set(blockNumber, meta)
    return meta
  } catch {
    return { date: '--', timestamp: 0 }
  }
}

function Transactions() {
  const navigate = useNavigate()
  const {
    walletAddress,
    walletError,
    isSepolia,
    connectWallet,
  } = useWallet()

  const [transactions, setTransactions] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [partialWarning, setPartialWarning] = useState('')

  const [searchQuery, setSearchQuery] = useState('')
  const [typeFilter, setTypeFilter] = useState('All')
  const [statusFilter, setStatusFilter] = useState('All')
  const [sortOrder, setSortOrder] = useState('newest')

  const [copiedHash, setCopiedHash] = useState('')
  const [selectedTxId, setSelectedTxId] = useState('')
  const [refreshTick, setRefreshTick] = useState(0)

  const [totalSupplied, setTotalSupplied] = useState('0')
  const [totalBorrowed, setTotalBorrowed] = useState('0')
  const [totalRepaid, setTotalRepaid] = useState('0')

  const requestIdRef = useRef(0)

  const resetTransactionState = useCallback(() => {
    setTransactions([])
    setTotalSupplied('0')
    setTotalBorrowed('0')
    setTotalRepaid('0')
    setPartialWarning('')
    setSelectedTxId('')
  }, [])

  const loadTransactions = useCallback(
    async (address, requestId) => {
      const isCurrent = () => requestId === requestIdRef.current

      if (!address) {
        resetTransactionState()
        setError('')
        return
      }

      const wallet = address.toLowerCase()

      const provider = new JsonRpcProvider(
        SEPOLIA_RPC_URL,
        SEPOLIA_CHAIN_ID,
        { staticNetwork: true }
      )

      const [network, latestBlock] = await Promise.all([
        provider.getNetwork(),
        provider.getBlockNumber(),
      ])

      if (!isCurrent()) return

      if (Number(network.chainId) !== SEPOLIA_CHAIN_ID) {
        throw new Error('Transaction log RPC is not connected to Sepolia.')
      }

      const poolRanges = [
        {
          address: CURRENT_LENDING_POOL,
          fromBlock: Math.max(latestBlock - 50000, 0),
          toBlock: latestBlock,
        },
        {
          address: OLD_LENDING_POOL,
          fromBlock: 11509000,
          toBlock: 11617000,
        },
      ]

      const chunkRequests = []
      for (const pool of poolRanges) {
        for (
          let start = pool.fromBlock;
          start <= pool.toBlock;
          start += CHUNK_SIZE
        ) {
          const end = Math.min(start + CHUNK_SIZE - 1, pool.toBlock)
          chunkRequests.push({
            address: pool.address,
            fromBlock: start,
            toBlock: end,
          })
        }
      }

      const matchedLogs = []
      let failedChunkCount = 0

      for (let i = 0; i < chunkRequests.length; i += CHUNK_BATCH_SIZE) {
        if (!isCurrent()) return

        const batch = chunkRequests.slice(i, i + CHUNK_BATCH_SIZE)
        const results = await Promise.allSettled(
          batch.map((chunk) =>
            provider.getLogs({
              address: chunk.address,
              fromBlock: chunk.fromBlock,
              toBlock: chunk.toBlock,
              topics: [EVENT_TOPICS],
            })
          )
        )

        results.forEach((result, idx) => {
          if (result.status === 'fulfilled') {
            for (const log of result.value) {
              matchedLogs.push({
                log,
                poolAddress: batch[idx].address,
              })
            }
          } else {
            failedChunkCount += 1
          }
        })
      }

      if (!isCurrent()) return

      if (failedChunkCount === chunkRequests.length && chunkRequests.length > 0) {
        throw new Error(
          'Unable to reach Sepolia event logs right now. Please try again.'
        )
      }

      const decodedEntries = []
      let supplied = 0
      let withdrawn = 0
      let borrowed = 0
      let repaid = 0

      for (const { log, poolAddress } of matchedLogs) {
        try {
          if (!log.topics || log.topics.length === 0) continue

          const eventTopic = log.topics[0]
          const logIndex = log.index ?? log.logIndex ?? 0

          if (eventTopic === TOPIC_COLLATERAL_DEPOSITED) {
            const user = topicToAddress(log.topics[1])
            if (user !== wallet) continue

            const amountWei =
              log.topics.length >= 3
                ? hexToBigInt(log.topics[2])
                : readDataWord(log.data, 0)

            const amountNum = Number(formatEther(amountWei))
            supplied += amountNum

            decodedEntries.push({
              id: `${log.transactionHash}-${logIndex}-Deposit`,
              type: 'Deposit',
              asset: 'ETH',
              numericAmount: amountNum,
              amount: `${amountNum.toFixed(6)} ETH`,
              status: 'Confirmed',
              hash: log.transactionHash,
              blockNumber: log.blockNumber,
              logIndex,
              walletAddress: user,
              poolAddress,
              details: 'Deposited ETH collateral into LendingPool.',
            })
            continue
          }

          if (eventTopic === TOPIC_COLLATERAL_WITHDRAWN) {
            const user = topicToAddress(log.topics[1])
            if (user !== wallet) continue

            const amountWei = readDataWord(log.data, 0)
            const amountNum = Number(formatEther(amountWei))
            withdrawn += amountNum

            decodedEntries.push({
              id: `${log.transactionHash}-${logIndex}-Withdraw`,
              type: 'Withdraw',
              asset: 'ETH',
              numericAmount: amountNum,
              amount: `${amountNum.toFixed(6)} ETH`,
              status: 'Confirmed',
              hash: log.transactionHash,
              blockNumber: log.blockNumber,
              logIndex,
              walletAddress: user,
              poolAddress,
              details: 'Withdrew ETH collateral from LendingPool.',
            })
            continue
          }

          if (eventTopic === TOPIC_BORROWED) {
            const user = topicToAddress(log.topics[1])
            if (user !== wallet) continue

            const amountWei = readDataWord(log.data, 0)
            const amountNum = Number(formatUnits(amountWei, 6))
            borrowed += amountNum

            decodedEntries.push({
              id: `${log.transactionHash}-${logIndex}-Borrow`,
              type: 'Borrow',
              asset: 'USDC',
              numericAmount: amountNum,
              amount: `${amountNum.toFixed(4)} USDC`,
              status: 'Confirmed',
              hash: log.transactionHash,
              blockNumber: log.blockNumber,
              logIndex,
              walletAddress: user,
              poolAddress,
              details: 'Borrowed USDC against deposited ETH collateral.',
            })
            continue
          }

          if (eventTopic === TOPIC_REPAID) {
            const user = topicToAddress(log.topics[1])
            if (user !== wallet) continue

            const amountWei = readDataWord(log.data, 0)
            const amountNum = Number(formatUnits(amountWei, 6))
            repaid += amountNum

            decodedEntries.push({
              id: `${log.transactionHash}-${logIndex}-Repay`,
              type: 'Repay',
              asset: 'USDC',
              numericAmount: amountNum,
              amount: `${amountNum.toFixed(4)} USDC`,
              status: 'Confirmed',
              hash: log.transactionHash,
              blockNumber: log.blockNumber,
              logIndex,
              walletAddress: user,
              poolAddress,
              details: 'Repaid USDC debt to LendingPool.',
            })
            continue
          }

          if (eventTopic === TOPIC_LIQUIDATED) {
            const borrower = topicToAddress(log.topics[1])
            const liquidator = topicToAddress(log.topics[2])

            if (borrower !== wallet && liquidator !== wallet) continue

            const debtRepaidNum = Number(
              formatUnits(readDataWord(log.data, 0), 6)
            )
            const collateralSeizedNum = Number(
              formatEther(readDataWord(log.data, 1))
            )

            decodedEntries.push({
              id: `${log.transactionHash}-${logIndex}-Liquidation`,
              type: 'Liquidation',
              asset: 'ETH / USDC',
              numericAmount: debtRepaidNum,
              amount: `${debtRepaidNum.toFixed(4)} USDC`,
              status: 'Confirmed',
              hash: log.transactionHash,
              blockNumber: log.blockNumber,
              logIndex,
              walletAddress: borrower === wallet ? borrower : liquidator,
              poolAddress,
              details: `${
                borrower === wallet ? 'Borrower position liquidated' : 'Executed liquidation'
              }: ${debtRepaidNum.toFixed(4)} USDC repaid, ${collateralSeizedNum.toFixed(
                6
              )} ETH collateral seized.`,
            })
          }
        } catch (eventError) {
          console.error('Failed to decode blockchain event:', eventError)
        }
      }

      const blockTimestampCache = new Map()
      const uniqueBlocks = [
        ...new Set(decodedEntries.map((item) => item.blockNumber)),
      ]

      await Promise.all(
        uniqueBlocks.map((blockNumber) =>
          getBlockMeta(provider, blockNumber, blockTimestampCache)
        )
      )

      if (!isCurrent()) return

      const enriched = decodedEntries.map((entry) => {
        const meta = blockTimestampCache.get(entry.blockNumber) || {
          date: '--',
          timestamp: 0,
        }
        return {
          ...entry,
          date: meta.date,
          timestamp: meta.timestamp,
        }
      })

      const uniqueTransactions = Array.from(
        new Map(enriched.map((tx) => [tx.id, tx])).values()
      )

      setTransactions(uniqueTransactions)
      setTotalSupplied(Math.max(supplied - withdrawn, 0).toFixed(6))
      setTotalBorrowed(borrowed.toFixed(4))
      setTotalRepaid(repaid.toFixed(4))
      setPartialWarning(
        failedChunkCount > 0
          ? `${failedChunkCount} historical block chunk(s) could not be queried; some older events may be omitted.`
          : ''
      )
      setError('')
    },
    [resetTransactionState]
  )

  useEffect(() => {
    const requestId = ++requestIdRef.current

    if (!walletAddress || !isSepolia) {
      resetTransactionState()
      setError('')
      setLoading(false)
      return () => {
        requestIdRef.current += 1
      }
    }

    const runFetch = async () => {
      try {
        setLoading(true)
        setError('')
        await loadTransactions(walletAddress, requestId)
      } catch (fetchError) {
        console.error('Failed to load transactions:', fetchError)

        if (requestId === requestIdRef.current) {
          resetTransactionState()
          setError(
            fetchError?.shortMessage ||
              fetchError?.message ||
              'Failed to load Sepolia blockchain transactions.'
          )
        }
      } finally {
        if (requestId === requestIdRef.current) {
          setLoading(false)
        }
      }
    }

    runFetch()

    return () => {
      requestIdRef.current += 1
    }
  }, [
    walletAddress,
    isSepolia,
    refreshTick,
    loadTransactions,
    resetTransactionState,
  ])

  const statusCounts = useMemo(() => {
    const confirmed = transactions.filter(
      (tx) => tx.status === 'Confirmed'
    ).length
    const pending = transactions.filter(
      (tx) => tx.status === 'Pending'
    ).length
    const failed = transactions.filter(
      (tx) => tx.status === 'Failed'
    ).length

    return { confirmed, pending, failed }
  }, [transactions])

  const filteredTransactions = useMemo(() => {
    const normalizedSearch = searchQuery.trim().toLowerCase()

    const matching = transactions.filter((transaction) => {
      if (typeFilter !== 'All' && transaction.type !== typeFilter) {
        return false
      }

      if (statusFilter !== 'All' && transaction.status !== statusFilter) {
        return false
      }

      if (normalizedSearch) {
        const hashLower = String(transaction.hash || '').toLowerCase()
        const typeLower = String(transaction.type || '').toLowerCase()
        if (
          !hashLower.includes(normalizedSearch) &&
          !typeLower.includes(normalizedSearch)
        ) {
          return false
        }
      }

      return true
    })

    return [...matching].sort((a, b) => {
      if (b.blockNumber !== a.blockNumber) {
        return sortOrder === 'newest'
          ? b.blockNumber - a.blockNumber
          : a.blockNumber - b.blockNumber
      }

      if (b.timestamp !== a.timestamp) {
        return sortOrder === 'newest'
          ? b.timestamp - a.timestamp
          : a.timestamp - b.timestamp
      }

      return sortOrder === 'newest'
        ? b.logIndex - a.logIndex
        : a.logIndex - b.logIndex
    })
  }, [transactions, typeFilter, statusFilter, searchQuery, sortOrder])

  const selectedTransaction = useMemo(
    () => transactions.find((tx) => tx.id === selectedTxId) || null,
    [transactions, selectedTxId]
  )

  const hasActiveFilters =
    searchQuery.trim() !== '' ||
    typeFilter !== 'All' ||
    statusFilter !== 'All' ||
    sortOrder !== 'newest'

  const handleClearFilters = () => {
    setSearchQuery('')
    setTypeFilter('All')
    setStatusFilter('All')
    setSortOrder('newest')
  }

  const handleCopyHash = async (hash) => {
    if (!hash || !navigator?.clipboard) return
    try {
      await navigator.clipboard.writeText(hash)
      setCopiedHash(hash)
      setTimeout(() => {
        setCopiedHash((prev) => (prev === hash ? '' : prev))
      }, 1800)
    } catch (copyError) {
      console.error('Copy failed:', copyError)
    }
  }

  const handleWalletAction = async () => {
    try {
      await connectWallet()
    } catch (connectError) {
      console.error('Wallet connection error:', connectError)
    }
  }

  return (
    <div className="transactions-page">

      {/* HEADER */}
      <div className="transactions-header">

        <div>
          <p className="eyebrow">
            ACTIVITY
          </p>

          <h1>
            Transactions
          </h1>

          <p className="subtitle">
            View your confirmed LendingPool activity queried from Sepolia contract event logs.
          </p>
        </div>

        <div className="transactions-header-actions">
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
              {loading ? 'Loading...' : 'Refresh'}
            </button>
          )}
        </div>

      </div>


      {walletError && (
        <p className="wallet-error">
          {walletError}
        </p>
      )}


      {partialWarning && !error && (
        <div className="transactions-feedback transactions-feedback--warning">
          <span>{partialWarning}</span>
        </div>
      )}


      {!walletAddress && (
        <div className="transactions-panel">
          <div className="transaction-empty">
            <div className="transaction-empty-icon">≡</div>
            <h3>Connect your wallet</h3>
            <p>
              Connect MetaMask on the Ethereum Sepolia network to scan your on-chain LendingPool Deposit, Withdraw, Borrow, and Repay events.
            </p>
            <div className="transactions-empty-actions">
              <button
                type="button"
                className="wallet-btn"
                onClick={handleWalletAction}
              >
                Connect Wallet
              </button>
              <button
                type="button"
                className="secondary-btn"
                onClick={() => navigate('/portfolio')}
              >
                View Portfolio
              </button>
            </div>
          </div>
        </div>
      )}


      {walletAddress && !isSepolia && (
        <div className="transactions-panel">
          <div className="transaction-empty">
            <div className="transaction-empty-icon">!</div>
            <h3>Wrong network detected</h3>
            <p>
              Switch MetaMask to Ethereum Sepolia to view historical transactions recorded by the Sepolia LendingPool contract.
            </p>
            <div className="transactions-empty-actions">
              <button
                type="button"
                className="wallet-btn"
                onClick={handleWalletAction}
              >
                Switch to Sepolia
              </button>
              <button
                type="button"
                className="secondary-btn"
                onClick={() => navigate('/portfolio')}
              >
                Back to Portfolio
              </button>
            </div>
          </div>
        </div>
      )}


      {walletAddress && isSepolia && error && (
        <div className="transactions-feedback transactions-feedback--error">
          <span>{error}</span>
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


      {walletAddress && isSepolia && (
        <>
          {/* SUMMARY CARDS */}
          <div className="transaction-summary">

            <div className="transaction-summary-card">
              <span>Total Transactions</span>
              <strong>{loading ? '...' : transactions.length}</strong>
              <small>
                {statusCounts.confirmed} Confirmed · {statusCounts.pending} Pending · {statusCounts.failed} Failed
              </small>
            </div>

            <div className="transaction-summary-card">
              <span>Net Supplied (Events)</span>
              <strong>{loading ? '...' : `${totalSupplied} ETH`}</strong>
              <small>Deposited minus withdrawn ETH events</small>
            </div>

            <div className="transaction-summary-card">
              <span>Total Borrowed</span>
              <strong>{loading ? '...' : `${totalBorrowed} USDC`}</strong>
              <small>Cumulative Borrowed event logs</small>
            </div>

            <div className="transaction-summary-card">
              <span>Total Repaid</span>
              <strong>{loading ? '...' : `${totalRepaid} USDC`}</strong>
              <small>Cumulative Repaid event logs</small>
            </div>

          </div>


          {/* MAIN TABLE PANEL */}
          <div className="transactions-panel">

            <div className="transactions-panel-header">
              <div>
                <p className="panel-eyebrow">ON-CHAIN LOGS</p>
                <h2>Transaction History</h2>
              </div>

              <span className="transaction-live-badge">
                {loading
                  ? 'SCANNING SEPOLIA...'
                  : `${filteredTransactions.length} SHOWN`}
              </span>
            </div>

            {/* FILTER & SEARCH TOOLBAR */}
            <div className="transactions-toolbar">

              <input
                type="text"
                className="transactions-search-input"
                placeholder="Search by tx hash or type..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                aria-label="Search transactions by hash or type"
              />

              <select
                className="transactions-select"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                aria-label="Filter by transaction type"
              >
                <option value="All">All Types</option>
                <option value="Deposit">Deposit</option>
                <option value="Withdraw">Withdraw</option>
                <option value="Borrow">Borrow</option>
                <option value="Repay">Repay</option>
                <option value="Liquidation">Liquidation</option>
              </select>

              <select
                className="transactions-select"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                aria-label="Filter by transaction status"
              >
                <option value="All">All Statuses</option>
                <option value="Confirmed">Confirmed</option>
                <option value="Pending">Pending</option>
                <option value="Failed">Failed</option>
              </select>

              <select
                className="transactions-select"
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value)}
                aria-label="Sort transactions"
              >
                <option value="newest">Newest First</option>
                <option value="oldest">Oldest First</option>
              </select>

              {hasActiveFilters && (
                <button
                  type="button"
                  className="secondary-btn transactions-clear-btn"
                  onClick={handleClearFilters}
                >
                  Clear Filters
                </button>
              )}

            </div>

            {/* STATES */}
            {loading && transactions.length === 0 ? (
              <div className="transaction-empty">
                <div className="transaction-empty-icon">↻</div>
                <h3>Loading Sepolia transactions...</h3>
                <p>
                  Querying recent LendingPool smart-contract event logs for {walletAddress.slice(0, 6)}...{walletAddress.slice(-4)}.
                </p>
              </div>
            ) : transactions.length === 0 ? (
              <div className="transaction-empty">
                <div className="transaction-empty-icon">≡</div>
                <h3>No transactions recorded</h3>
                <p>
                  No confirmed LendingPool Deposit, Withdraw, Borrow, or Repay events were found for this address in the scanned Sepolia block range.
                </p>
                <div className="transactions-empty-actions">
                  <button
                    type="button"
                    className="wallet-btn"
                    onClick={() => navigate('/lend')}
                  >
                    Start Lending
                  </button>
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() => navigate('/portfolio')}
                  >
                    View Portfolio
                  </button>
                </div>
              </div>
            ) : filteredTransactions.length === 0 ? (
              <div className="transaction-empty">
                <div className="transaction-empty-icon">?</div>
                <h3>No matching transactions</h3>
                <p>
                  Try clearing your search hash or type/status filters to view all {transactions.length} recorded transactions.
                </p>
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={handleClearFilters}
                >
                  Clear Filters
                </button>
              </div>
            ) : (
              <div className="transaction-table">

                <div className="transaction-table-header">
                  <span>TYPE</span>
                  <span>ASSET</span>
                  <span>AMOUNT</span>
                  <span>STATUS</span>
                  <span>DATE &amp; TIME</span>
                  <span>BLOCK</span>
                  <span>TX HASH</span>
                  <span>DETAILS</span>
                </div>

                <div className="transaction-rows">
                  {filteredTransactions.map((tx) => {
                    const isSelected = tx.id === selectedTxId
                    const validHash = isValidTxHash(tx.hash)

                    return (
                      <div
                        className={`transaction-row ${
                          isSelected ? 'transaction-row--active' : ''
                        }`}
                        key={tx.id}
                      >
                        <span className={`tx-type-badge tx-type-badge--${getTypeTone(tx.type)}`}>
                          {tx.type}
                        </span>

                        <span>{tx.asset}</span>

                        <strong>{tx.amount}</strong>

                        <span className={`tx-status-badge tx-status-badge--${tx.status.toLowerCase()}`}>
                          {tx.status}
                        </span>

                        <span>{tx.date}</span>

                        <span>#{tx.blockNumber}</span>

                        <div className="tx-hash-cell">
                          {validHash ? (
                            <>
                              <a
                                href={`${SEPOLIA_ETHERSCAN_TX_URL}${tx.hash}`}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {tx.hash.slice(0, 8)}...{tx.hash.slice(-6)}
                              </a>
                              <button
                                type="button"
                                className="tx-copy-btn"
                                onClick={() => handleCopyHash(tx.hash)}
                                title="Copy transaction hash"
                              >
                                {copiedHash === tx.hash ? 'Copied' : 'Copy'}
                              </button>
                            </>
                          ) : (
                            <span>Hash Unavailable</span>
                          )}
                        </div>

                        <button
                          type="button"
                          className="tx-details-btn"
                          onClick={() =>
                            setSelectedTxId((prev) =>
                              prev === tx.id ? '' : tx.id
                            )
                          }
                        >
                          {isSelected ? 'Hide' : 'Details'}
                        </button>
                      </div>
                    )
                  })}
                </div>

              </div>
            )}

          </div>


          {/* SELECTED TRANSACTION DETAILS */}
          {selectedTransaction && (
            <section className="transactions-panel tx-detail-panel">
              <div className="transactions-panel-header">
                <div>
                  <p className="panel-eyebrow">TRANSACTION DETAILS</p>
                  <h2>
                    {selectedTransaction.type} · {selectedTransaction.amount}
                  </h2>
                </div>

                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => setSelectedTxId('')}
                >
                  Close
                </button>
              </div>

              <div className="tx-detail-grid">
                <div className="tx-detail-item">
                  <span>Transaction Type</span>
                  <strong>{selectedTransaction.type}</strong>
                </div>

                <div className="tx-detail-item">
                  <span>Amount &amp; Asset</span>
                  <strong>{selectedTransaction.amount} ({selectedTransaction.asset})</strong>
                </div>

                <div className="tx-detail-item">
                  <span>Status</span>
                  <strong>{selectedTransaction.status}</strong>
                </div>

                <div className="tx-detail-item">
                  <span>Date &amp; Time</span>
                  <strong>{selectedTransaction.date}</strong>
                </div>

                <div className="tx-detail-item">
                  <span>Block Number</span>
                  <strong>#{selectedTransaction.blockNumber}</strong>
                </div>

                <div className="tx-detail-item">
                  <span>Wallet Address</span>
                  <strong>{selectedTransaction.walletAddress}</strong>
                </div>

                <div className="tx-detail-item tx-detail-item--wide">
                  <span>Transaction Hash</span>
                  <div className="tx-detail-hash-row">
                    <strong>{selectedTransaction.hash || 'Unavailable'}</strong>
                    {isValidTxHash(selectedTransaction.hash) && (
                      <>
                        <button
                          type="button"
                          className="secondary-btn"
                          onClick={() => handleCopyHash(selectedTransaction.hash)}
                        >
                          {copiedHash === selectedTransaction.hash ? 'Copied' : 'Copy Hash'}
                        </button>
                        <a
                          href={`${SEPOLIA_ETHERSCAN_TX_URL}${selectedTransaction.hash}`}
                          target="_blank"
                          rel="noreferrer"
                          className="wallet-btn tx-explorer-link"
                        >
                          View on Sepolia Etherscan ↗
                        </a>
                      </>
                    )}
                  </div>
                </div>

                <div className="tx-detail-item tx-detail-item--wide">
                  <span>Event Summary</span>
                  <strong>{selectedTransaction.details}</strong>
                </div>
              </div>
            </section>
          )}


          {/* DATA SOURCE NOTE */}
          <div className="transaction-info">
            <div className="transaction-info-icon">◆</div>
            <div>
              <h3>Sepolia On-Chain Event History</h3>
              <p>
                Transactions shown here are fetched directly from confirmed LendingPool smart-contract event logs on Ethereum Sepolia (including current and legacy deployments). Unconfirmed pending or reverted transactions do not emit contract events.
              </p>
            </div>
          </div>
        </>
      )}

    </div>
  )
}

export default Transactions
