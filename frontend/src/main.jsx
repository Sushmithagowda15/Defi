import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'

import './styles/tokens.css'
import './index.css'
import App from './App.jsx'
import { AuthProvider } from './context/AuthContext.jsx'
import { WalletProvider } from './context/WalletContext.jsx'
import { RiskProvider } from './context/RiskContext.jsx'
import { PinProvider } from './context/PinContext.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <WalletProvider>
          <RiskProvider>
            <PinProvider>
              <App />
            </PinProvider>
          </RiskProvider>
        </WalletProvider>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
)
