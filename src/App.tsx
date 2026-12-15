
import { useEffect, useMemo, useRef, useState } from 'react'
import './App.css'
type Tenant = {
  id: string
  companyId: number
  name: string
  city: string
  channel: string
  status: string
  currency: string
}

type CompanyApi = {
  company_id: number
  company_code: string
  company_name: string
  currency_code: string
  address: string | null
  country: string
}
type ProductApi = {
  product_id: number
  company_id: number
  sku: string
  product_name: string
  category: string | null
  brand: string | null
  unit_name: string
  cost_price: number | string
  selling_price: number | string
 tax_rate: number | string
  quantity_on_hand: number | string
  reorder_level: number | string
}

type Product = {
  id: number
  tenantId: string
  name: string
  category: string
  sku: string
  stock: number
  price: number
  taxRate: number
  cost: number
  brand: string
  unitName: string
  reorderLevel: number
}

type CartItem = {
  id: number
  name: string
  sku: string
  price: number
  quantity: number
}
type CompanyRole = {
  role_id: number
  role_name: string
  description: string | null
  is_active: number
}

type RolePermission = {
  permission_id: number
  permission_code: string
  permission_name: string
  module: string
}
type View = 'sales' | 'inventory' | 'customers' | 'reports' | 'drafts' | 'employees' | 'integrations'
type DraftBill = {
  sale_id: number
  sale_number: string
  sale_date: string
  sale_status: string
  subtotal: number | string
  tax_amount: number | string
  total_amount: number | string
}
 const backend = import.meta.env.VITE_API_BASE_URL || ''
const navItems: { id: View; label: string }[] = [
  { id: 'sales', label: 'Sales' },
  { id: 'inventory', label: 'Inventory' },
  { id: 'customers', label: 'Customers' },
  { id: 'reports', label: 'Reports' },
  { id: 'drafts', label: 'Draft Bills' },
    { id: 'employees', label: 'Employees' },
  { id: 'integrations', label: 'Integrations' },
]

function formatMoney(amount: number, currency = 'KES') {
  return `${currency} ${amount.toLocaleString('en-KE', {
    maximumFractionDigits: 2,
  })}`
}

function getStockStatus(stock: number) {
  if (stock <= 0) return 'Out of stock'
  if (stock <= 5) return 'Low stock'
  return 'In stock'
}

function App() {
  const [isProfileMenuOpen, setIsProfileMenuOpen] = useState(false)
  const profileMenuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
  if (!isProfileMenuOpen) return

  function handleOutsideClick(event: MouseEvent) {
    if (
      profileMenuRef.current &&
      !profileMenuRef.current.contains(event.target as Node)
    ) {
      setIsProfileMenuOpen(false)
    }
  }

  function handleEscape(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      setIsProfileMenuOpen(false)
    }
  }

  document.addEventListener('mousedown', handleOutsideClick)
  document.addEventListener('keydown', handleEscape)

  return () => {
    document.removeEventListener('mousedown', handleOutsideClick)
    document.removeEventListener('keydown', handleEscape)
  }
}, [isProfileMenuOpen])
    const [authChecked, setAuthChecked] = useState(false)
  const [authenticatedUser, setAuthenticatedUser] = useState<{
    user_id: number
    company_id: number
    full_name: string
    email: string
   company_role_name: string
    is_company_owner: boolean
    company_code: string
    company_name: string
    auth_method?: string
  } | null>(null)

  const [loginEmail, setLoginEmail] = useState('')
  const [loginPassword, setLoginPassword] = useState('')
  const [showLoginPassword, setShowLoginPassword] = useState(false)
  const [loginCompanyCode, setLoginCompanyCode] = useState('')
  const [loginError, setLoginError] = useState('')
  const [loginLoading, setLoginLoading] = useState(false)
  const [terminalActivationLoading, setTerminalActivationLoading] = useState(false)
  const [pinLoginLoading, setPinLoginLoading] = useState(false)
  const [pinEmployees, setPinEmployees] = useState<
  {
    user_id: number
    full_name: string
    company_role_name: string
  }[]
>([])

const [selectedPinEmployee, setSelectedPinEmployee] = useState('')
const [employeePin, setEmployeePin] = useState('')
const [pinEmployeesLoading, setPinEmployeesLoading] = useState(false)
const [pinLoginError, setPinLoginError] = useState('')
  const [authMode, setAuthMode] = useState<
  'login' | 'forgot' | 'reset' | 'invite' | 'employee-pin'
>(() => {
  const path = window.location.pathname

  if (path === '/accept-invitation') {
    return 'invite'
  }

  if (path === '/reset-password') {
    return 'reset'
  }

  return 'login'
})
async function handleEmployeePinLogin() {

  if (!selectedPinEmployee || !/^\d{4}$/.test(employeePin)) {
    setPinLoginError('Select your account and enter your four-digit PIN.')
    return
  }

  setPinLoginLoading(true)
  setPinLoginError('')

  try {
    const response = await fetch(backend +'/api/auth/pin/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        employee_id: Number(selectedPinEmployee),
        pin: employeePin,
      }),
    })

    const data = await response.json()

    if (!response.ok) {
      throw new Error(data.message || 'Employee sign-in failed.')
    }

    const sessionResponse = await fetch(backend +'/api/auth/me')

    if (!sessionResponse.ok) {
      throw new Error('Unable to verify the employee session.')
    }

    const sessionData = await sessionResponse.json()

    if (!sessionData.user || sessionData.user.is_company_owner) {
      throw new Error('Employee session could not be verified.')
    }

    setAuthenticatedUser(sessionData.user)
    setEmployeePin('')
    setSelectedPinEmployee('')
    setPinEmployees([])
    setAuthMode('login')
    setActiveView('sales')
  } catch (error) {
    setPinLoginError(
      error instanceof Error
        ? error.message
        : 'Employee sign-in failed. Please try again.'
    )
  } finally {
    setPinLoginLoading(false)
  }
}
async function validateResetToken() {
  if (!resetToken) {
    setResetTokenStatus('invalid')
    return
  }

  setResetTokenStatus('checking')

  try {
    const response = await fetch(backend +'/api/auth/validate-reset-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: resetToken }),
    })

    if (response.ok) {
      setResetTokenStatus('valid')
    } else if (response.status === 400) {
      setResetTokenStatus('invalid')
    } else {
      setResetTokenStatus('error')
    }
  } catch {
    setResetTokenStatus('error')
  }
}
const [resetToken, setResetToken] = useState(
  () => new URLSearchParams(window.location.search).get('token') || ''
)
const [resetTokenStatus, setResetTokenStatus] = useState<
  'checking' | 'valid' | 'invalid' | 'error' | 'success'
>('checking')
const [authMessage, setAuthMessage] = useState('')
const [authActionLoading, setAuthActionLoading] = useState(false)
const [newPassword, setNewPassword] = useState('')
const [confirmNewPassword, setConfirmNewPassword] = useState('')
const [showNewPassword, setShowNewPassword] = useState(false)
const [showConfirmNewPassword, setShowConfirmNewPassword] = useState(false)
const [invitationToken] = useState(
  () => new URLSearchParams(window.location.search).get('token') || ''
)
const [invitationStatus, setInvitationStatus] = useState<
  'checking' | 'valid' | 'invalid' | 'error'
>('checking')
const [invitationDetails, setInvitationDetails] = useState<{
  full_name: string
  email: string
  company_name: string
  role_name: string
} | null>(null)
const [invitationPassword, setInvitationPassword] = useState('')
const [invitationConfirmPassword, setInvitationConfirmPassword] = useState('')
const [invitationPin, setInvitationPin] = useState('')
async function validateInvitation() {
  if (!invitationToken) {
    setInvitationStatus('invalid')
    return
  }

  setInvitationStatus('checking')

  try {
    const response = await fetch(
      '/api/employee-invitations/validate',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: invitationToken }),
      }
    )

    const data = await response.json()

    if (response.ok) {
      setInvitationDetails(data.invitation)
      setInvitationStatus('valid')
    } else if (response.status === 400) {
      setInvitationStatus('invalid')
    } else {
      setInvitationStatus('error')
    }
  } catch {
    setInvitationStatus('error')
  }
}
useEffect(() => {
  if (authMode === 'reset') {
    validateResetToken()
  }

  if (authMode === 'invite') {
    validateInvitation()
  }
}, [authMode, resetToken, invitationToken])
useEffect(() => {
  if (authMode !== 'employee-pin') {
    return
  }

  let cancelled = false

  async function loadPinEmployees() {
    setPinEmployeesLoading(true)
    setPinLoginError('')
    setPinEmployees([])

    try {
      const response = await fetch(backend +'/api/auth/pin/employees')
      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.message || 'Unable to load employees.')
      }

      if (!cancelled) {
        setPinEmployees(data.employees || [])
      }
    } catch (error) {
      if (!cancelled) {
        setPinLoginError(
          error instanceof Error
            ? error.message
            : 'Unable to load employees.'
        )
      }
    } finally {
      if (!cancelled) {
        setPinEmployeesLoading(false)
      }
    }
  }

  void loadPinEmployees()

  return () => {
    cancelled = true
  }
}, [authMode, authenticatedUser])
  const [savedAccounts, setSavedAccounts] = useState<
    {
  email: string
  companyCode: string
  companyName: string
  fullName: string
  companyRoleName: string
}[]
  >([])
  const [selectedSavedAccount, setSelectedSavedAccount] = useState<string | null>(null)
  const [tenants, setTenants] = useState<Tenant[]>([])
  const [companiesLoading, setCompaniesLoading] = useState(true)
  const [companiesError, setCompaniesError] = useState('')
  const [selectedTenantId, setSelectedTenantId] = useState('omera')
  const [activeView, setActiveView] = useState<View>('sales')
  const [query, setQuery] = useState('')
  const [products, setProducts] = useState<Product[]>([])
  const [cart, setCart] = useState<CartItem[]>([])
  const [draftBills, setDraftBills] = useState<DraftBill[]>([])
  const [customerName, setCustomerName] = useState('')
const [customerPhone, setCustomerPhone] = useState('')
  const [editingDraftId, setEditingDraftId] = useState<number | null>(null)
const [draftBillsLoading, setDraftBillsLoading] = useState(false)
const [draftBillsError, setDraftBillsError] = useState('')
const [productsLoading, setProductsLoading] = useState(false)
const [productsError, setProductsError] = useState('')
const [selectedBranchId, setSelectedBranchId] = useState<number | null>(null)
const [employeeRoles, setEmployeeRoles] = useState<
  { role_id: number; role_name: string; description: string | null }[]
>([])
const [companyRoles, setCompanyRoles] = useState<CompanyRole[]>([])
const [availablePermissions, setAvailablePermissions] = useState<RolePermission[]>([])
const [selectedPermissionIds, setSelectedPermissionIds] = useState<number[]>([])
const [rolesLoading, setRolesLoading] = useState(false)
const [roleSaving, setRoleSaving] = useState(false)
const [roleMessage, setRoleMessage] = useState('')
const [roleError, setRoleError] = useState('')
const [newRoleName, setNewRoleName] = useState('')
const [newRoleDescription, setNewRoleDescription] = useState('')
const [showRoleForm, setShowRoleForm] = useState(false)
const [editingRoleId, setEditingRoleId] = useState<number | null>(null)
const [employeeBranches, setEmployeeBranches] = useState<
  { branch_id: number; branch_name: string }[]
>([])

const [employeeFullName, setEmployeeFullName] = useState('')
const [employeeEmail, setEmployeeEmail] = useState('')
const [employeeRoleId, setEmployeeRoleId] = useState<number | null>(null)
const [employeeBranchIds, setEmployeeBranchIds] = useState<number[]>([])
const [employeesLoading, setEmployeesLoading] = useState(false)
const [employeeSaving, setEmployeeSaving] = useState(false)
const [employeeMessage, setEmployeeMessage] = useState('')
const [employeeError, setEmployeeError] = useState('')
const [showProductForm, setShowProductForm] = useState(false)
const [editingProduct, setEditingProduct] = useState<Product | null>(null)
const [savingProduct, setSavingProduct] = useState(false)
const [productFormMessage, setProductFormMessage] = useState('')
const [productFormError, setProductFormError] = useState('')
  const [paymentMethod, setPaymentMethod] = useState('Cash')
  const [mpesaTransactionId, setMpesaTransactionId] = useState<number | null>(null)
  const [amountGiven, setAmountGiven] = useState('')
  const [showPaymentPanel, setShowPaymentPanel] = useState(false)
  const [processingPayment, setProcessingPayment] = useState(false)
const [productsRefreshKey, setProductsRefreshKey] = useState(0)
  const [salesToday, setSalesToday] = useState(0)
  const [paymentsReceivedToday, setPaymentsReceivedToday] = useState(0)
  const [integrationStatus, setIntegrationStatus] = useState<any>(null)
  const [integrationLoading, setIntegrationLoading] = useState(false)
  const [integrationSaving, setIntegrationSaving] = useState(false)
  const [integrationMessage, setIntegrationMessage] = useState('')
  const [integrationError, setIntegrationError] = useState('')
  const [mpesaForm, setMpesaForm] = useState({
    environment: 'SANDBOX', enabled: false, consumer_key: '', consumer_secret: '',
    short_code: '', passkey: '', party_b: '', transaction_type: 'CustomerPayBillOnline',
  })
  const [etimsForm, setEtimsForm] = useState({
    environment: 'SANDBOX', enabled: false, kra_pin: '', branch_id: '00',
    device_serial_number: '', integration_token: '',
  })


  const [salesSummaryLoading, setSalesSummaryLoading] = useState(false)
  const [salesSummaryError, setSalesSummaryError] = useState("")
  const [lastSaleMessage, setLastSaleMessage] = useState('')
async function saveMpesaIntegration() {
  if (!selectedTenant || integrationSaving) return
  setIntegrationSaving(true); setIntegrationMessage(''); setIntegrationError('')
  try {
    const response = await fetch(`/api/companies/${selectedTenant.companyId}/integrations/mpesa`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(mpesaForm),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.message || 'Unable to save M-Pesa settings.')
    setIntegrationMessage(data.message || 'M-Pesa settings saved.')
    const statusResponse = await fetch(`/api/companies/${selectedTenant.companyId}/integrations`)
    const statusData = await statusResponse.json().catch(() => ({}))
    if (statusResponse.ok) setIntegrationStatus(statusData.integrations || null)
  } catch (error) {
    setIntegrationError(error instanceof Error ? error.message : 'Unable to save M-Pesa settings.')
  } finally { setIntegrationSaving(false) }
}

async function saveEtimsIntegration() {
  if (!selectedTenant || integrationSaving) return
  setIntegrationSaving(true); setIntegrationMessage(''); setIntegrationError('')
  try {
    const response = await fetch(`/api/companies/${selectedTenant.companyId}/integrations/etims`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(etimsForm),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.message || 'Unable to save eTIMS settings.')
    setIntegrationMessage(data.message || 'eTIMS settings saved.')
    const statusResponse = await fetch(`/api/companies/${selectedTenant.companyId}/integrations`)
    const statusData = await statusResponse.json().catch(() => ({}))
    if (statusResponse.ok) setIntegrationStatus(statusData.integrations || null)
  } catch (error) {
    setIntegrationError(error instanceof Error ? error.message : 'Unable to save eTIMS settings.')
  } finally { setIntegrationSaving(false) }
}

async function runIntegrationAction(action: 'register-c2b' | 'activate-etims') {
  if (!selectedTenant || integrationSaving) return
  setIntegrationSaving(true); setIntegrationMessage(''); setIntegrationError('')
  const url = action === 'register-c2b'
    ? `/api/companies/${selectedTenant.companyId}/integrations/mpesa/register-c2b`
    : `/api/companies/${selectedTenant.companyId}/integrations/etims/activate`
  try {
    const response = await fetch(url, { method: 'POST' })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.message || 'Integration action failed.')
    setIntegrationMessage(data.message || 'Integration action completed.')
    const statusResponse = await fetch(`/api/companies/${selectedTenant.companyId}/integrations`)
    const statusData = await statusResponse.json().catch(() => ({}))
    if (statusResponse.ok) setIntegrationStatus(statusData.integrations || null)
  } catch (error) {
    setIntegrationError(error instanceof Error ? error.message : 'Integration action failed.')
  } finally { setIntegrationSaving(false) }
}

async function handleLogout() {
  try {
    const response = await fetch(backend +'/api/auth/logout', {
      method: 'POST',
      credentials: 'include',
    })

    if (!response.ok) {
      throw new Error('Unable to log out securely. Please try again.')
    }

    window.location.replace('/')
  } catch (error) {
    alert(
      error instanceof Error
        ? error.message
        : 'Logout failed. Please try again.'
    )
  }
}
async function handleTerminalActivation() {
  setTerminalActivationLoading(true)

  try {
    const response = await fetch(backend +'/api/auth/terminal/activate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      credentials: 'include',
      body: JSON.stringify({
        terminal_name: 'Main POS Terminal',
      }),
    })

    const data = await response.json()

    if (!response.ok || !data.terminal_active) {
      throw new Error(data.message || 'Unable to activate POS terminal.')
    }

    setAuthenticatedUser(null)
    setEmployeePin('')
    setSelectedPinEmployee('')
    setPinEmployees([])
    setPinLoginError('')
    setLoginError('')
    setIsProfileMenuOpen(false)
    setAuthMode('employee-pin')
  } catch (error) {
    alert(
      error instanceof Error
        ? error.message
        : 'Terminal activation failed. Please try again.'
    )
  } finally {
    setTerminalActivationLoading(false)
  }
}
async function handleSwitchUser() {
  try {
    const response = await fetch(backend +'/api/auth/pin/switch-user', {
      method: 'POST',
      credentials: 'include',
    })

    const data = await response.json()

    if (!response.ok || !data.terminal_active) {
      throw new Error(data.message || 'Unable to switch employee.')
    }

    setAuthenticatedUser(null)
    setEmployeePin('')
    setSelectedPinEmployee('')
    setPinEmployees([])
    setPinLoginError('')
    setAuthMode('employee-pin')
    setActiveView('sales')
  } catch (error) {
    alert(
      error instanceof Error
        ? error.message
        : 'Unable to switch employee. Please try again.'
    )
  }
}
    async function handleLogin(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setLoginError('')
    setLoginLoading(true)

    try {
      const response = await fetch(backend +'/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          company_code: loginCompanyCode.trim(),
          email: loginEmail.trim(),
          password: loginPassword,
        }),
      })

      const data = await response.json()

      if (!response.ok || !data.user) {
        throw new Error(data.message || 'Login failed.')
      }

      setAuthenticatedUser(data.user)
      setLoginPassword('')

      const account = {
        email: data.user.email,
        companyCode: data.user.company_code,
        companyName: data.user.company_name,
        fullName: data.user.full_name,
        companyRoleName: data.user.company_role_name,
      }

      const storageKey = 'ochitech.savedAccounts'
      const existingAccounts = JSON.parse(
        localStorage.getItem(storageKey) || '[]',
      ) as typeof savedAccounts

      const updatedAccounts = [
        account,
        ...existingAccounts.filter(
          (item) =>
            item.email.toLowerCase() !== account.email.toLowerCase() ||
            item.companyCode.toLowerCase() !== account.companyCode.toLowerCase(),
        ),
      ]

      localStorage.setItem(storageKey, JSON.stringify(updatedAccounts))
      setSavedAccounts(updatedAccounts)
      setSelectedSavedAccount(`${account.companyCode}:${account.email}`)
    } catch (error) {
      setLoginError(
        error instanceof Error ? error.message : 'Unable to log in.',
      )
    } finally {
      setLoginLoading(false)
    }
  }

async function handleForgotPassword(event: React.FormEvent<HTMLFormElement>) {
  event.preventDefault()
  setAuthMessage('')
  setLoginError('')
  setAuthActionLoading(true)

  try {
    const response = await fetch(backend +'/api/auth/forgot-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        company_code: loginCompanyCode.trim(),
        email: loginEmail.trim(),
      }),
    })

    const data = await response.json()

    if (!response.ok) {
      throw new Error(data.message || 'Unable to process your request.')
    }

    setAuthMessage(data.message)
  } catch (error) {
    setAuthMessage(
      error instanceof Error ? error.message : 'Unable to process your request.'
    )
  } finally {
    setAuthActionLoading(false)
  }
}

async function handleResetPassword(event: React.FormEvent<HTMLFormElement>) {
  event.preventDefault()
  setAuthMessage('')

  if (newPassword.length < 12) {
    setAuthMessage('Your password must contain at least 12 characters.')
    return
  }

  if (newPassword !== confirmNewPassword) {
    setAuthMessage('The passwords do not match.')
    return
  }

  setAuthActionLoading(true)

  try {
    const response = await fetch(backend +'/api/auth/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: resetToken,
        new_password: newPassword,
      }),
    })

    const data = await response.json()

    if (!response.ok) {
      throw new Error(data.message || 'Unable to reset your password.')
    }

    setAuthMessage(data.message)
    setNewPassword('')
    setConfirmNewPassword('')
    setResetTokenStatus('success')
  } catch (error) {
    setAuthMessage(
      error instanceof Error ? error.message : 'Unable to reset your password.'
    )
  } finally {
    setAuthActionLoading(false)
  }
}
async function handleAcceptInvitation(
  event: React.FormEvent<HTMLFormElement>
) {
  event.preventDefault()
  setAuthMessage('')

  if (invitationPassword.length < 12) {
    setAuthMessage('Your password must contain at least 12 characters.')
    return
  }

  if (invitationPassword !== invitationConfirmPassword) {
    setAuthMessage('The passwords do not match.')
    return
  }

  if (!/^\d{4}$/.test(invitationPin)) {
    setAuthMessage('Your cashier PIN must contain exactly 4 digits.')
    return
  }

  setAuthActionLoading(true)

  try {
    const response = await fetch(backend +'/api/employee-invitations/accept', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: invitationToken,
        password: invitationPassword,
        pin: invitationPin,
      }),
    })

    const data = await response.json()

    if (!response.ok) {
      throw new Error(data.message || 'Unable to activate your account.')
    }

    setAuthMessage(data.message)
    setInvitationPassword('')
    setInvitationConfirmPassword('')
    setInvitationPin('')
  } catch (error) {
    setAuthMessage(
      error instanceof Error
        ? error.message
        : 'Unable to activate your account.'
    )
  } finally {
    setAuthActionLoading(false)
  }
}
async function loadDraftBills() {
  if (!selectedTenant) return

  try {
    setDraftBillsLoading(true)
    setDraftBillsError('')

    const response = await fetch(
      `/api/companies/${selectedTenant.companyId}/bills`,
    )

    const data = await response.json()

    if (!response.ok) {
      throw new Error(data.message || 'Unable to load draft bills.')
    }

    setDraftBills(data.bills ?? [])
  } catch (error) {
    setDraftBillsError(
      error instanceof Error
        ? error.message
        : 'Unable to load draft bills.',
    )
  } finally {
    setDraftBillsLoading(false)
  }
}
async function openDraftBill(billId: number) {
  if (!selectedTenant) return

  try {
    setLastSaleMessage('')

    const response = await fetch(
      `/api/companies/${selectedTenant.companyId}/bills/${billId}`,
    )

    const data = await response.json()

    if (!response.ok) {
      throw new Error(data.message || 'Unable to open draft bill.')
    }

    const loadedCart: CartItem[] = data.items.map(
      (item: {
        product_id: number
        product_name: string
        sku: string
        unit_price: string | number
        quantity: string | number
      }) => ({
        id: Number(item.product_id),
        name: item.product_name,
        sku: item.sku,
        price: Number(item.unit_price),
        quantity: Number(item.quantity),
      }),
    )

    setCart(loadedCart)
    setCustomerName(data.bill.customer_name || '')
setCustomerPhone(data.bill.customer_phone || '')
    setEditingDraftId(billId)
    setActiveView('sales')
    setLastSaleMessage(`Draft bill ${data.bill.sale_number} opened. Review it before proceeding.`)
  } catch (error) {
    setLastSaleMessage(
      error instanceof Error ? error.message : 'Unable to open draft bill.',
    )
  }
}

  useEffect(() => {
    try {
      const storageKey = 'ochitech.savedAccounts'
      const accounts = JSON.parse(
        localStorage.getItem(storageKey) || '[]',
      ) as typeof savedAccounts

      setSavedAccounts(accounts)

      if (accounts.length > 0) {
        setSelectedSavedAccount(
          `${accounts[0].companyCode}:${accounts[0].email}`,
        )
        setLoginEmail(accounts[0].email)
        setLoginCompanyCode(accounts[0].companyCode)
      }
    } catch {
      setSavedAccounts([])
    }
  }, [])

  useEffect(() => {
    let cancelled = false

    async function checkSession() {
      try {
        const response = await fetch(backend +'/api/auth/me')

        if (!response.ok) return

        const data = await response.json()

        if (cancelled) return

        if (data.terminal_active) {
          if (data.user) {
            setAuthenticatedUser(data.user)
            setLoginEmail(data.user.email)
            setLoginCompanyCode(data.user.company_code)
            setAuthMode('login')
          } else {
            setAuthenticatedUser(null)
            setAuthMode('employee-pin')
          }

          setActiveView('sales')
          return
        }

        if (data.user) {
          setAuthenticatedUser(data.user)
          setLoginEmail(data.user.email)
          setLoginCompanyCode(data.user.company_code)
        }
      } catch {
        // No active session. The login screen will be shown.
      } finally {
        if (!cancelled) setAuthChecked(true)
      }
    }

    void checkSession()

    return () => {
      cancelled = true
    }
  }, [])
useEffect(() => {
  if (activeView === 'drafts') {
    void loadDraftBills()
  }
}, [activeView, selectedTenantId])
 useEffect(() => {
  if (!authChecked || !authenticatedUser) return

  let cancelled = false

    async function loadCompanies() {
      try {
        setCompaniesLoading(true)
        setCompaniesError('')

        const response = await fetch(backend +'/api/companies')

        if (!response.ok) {
          throw new Error(`Company request failed (${response.status})`)
        }

        const data: { companies?: CompanyApi[] } = await response.json()

        const registeredCompanies: Tenant[] = (data.companies ?? []).map(
          (company) => ({
            id: company.company_code.toLowerCase(),
            companyId: company.company_id,
            name: company.company_name,
            city: company.address || company.country,
            channel: 'Business POS',
            status: 'Registered',
            currency: company.currency_code || 'KES',
          }),
        )

        if (cancelled) return

        setTenants(registeredCompanies)

        setSelectedTenantId((currentId) => {
          if (registeredCompanies.some((company) => company.id === currentId)) {
            return currentId
          }

          return registeredCompanies[0]?.id ?? ''
        })
      } catch (error) {
        if (!cancelled) {
          setCompaniesError(
            error instanceof Error
              ? error.message
              : 'Unable to load registered companies.',
          )
        }
      } finally {
        if (!cancelled) {
          setCompaniesLoading(false)
        }
      }
    }

    void loadCompanies()

    return () => {
      cancelled = true
    }
  }, [authChecked, authenticatedUser])
  useEffect(() => {
    if (activeView !== 'employees' || !selectedTenant) return

    let cancelled = false

    async function loadEmployeeOptions() {
      if (authenticatedUser?.is_company_owner !== true) {
  setEmployeesLoading(false)
  setRolesLoading(false)
  return
}
      try {
        setEmployeesLoading(true)
        setEmployeeError('')
setRolesLoading(true)
        const companyId = selectedTenant!.companyId
const [
  rolesResponse,
  branchesResponse,
  allRolesResponse,
  permissionsResponse,
] = await Promise.all([
  fetch(`/api/companies/${companyId}/employees/roles`),
  fetch(`/api/companies/${companyId}/employees/branches`),
  fetch(`/api/companies/${companyId}/employees/roles/all`),
  fetch(`/api/companies/${companyId}/employees/permissions`),
])
if (
  !rolesResponse.ok ||
  !branchesResponse.ok ||
  !allRolesResponse.ok ||
  !permissionsResponse.ok
) {
  throw new Error('Unable to load employee and role management information.')
}
const rolesData = await rolesResponse.json()
const branchesData = await branchesResponse.json()
const allRolesData = await allRolesResponse.json()
const permissionsData = await permissionsResponse.json()
        if (cancelled) return

        setEmployeeRoles(rolesData.roles ?? [])
        setEmployeeBranches(branchesData.branches ?? [])
        setCompanyRoles(allRolesData.roles ?? [])
setAvailablePermissions(permissionsData.permissions ?? [])
      } catch (error) {
        if (!cancelled) {
          setEmployeeError(
            error instanceof Error
              ? error.message
              : 'Unable to load employee information.',
          )
        }
      } finally {
        if (!cancelled) {
          setEmployeesLoading(false)
          setRolesLoading(false)
        }
      }
    }

    void loadEmployeeOptions()

    return () => {
      cancelled = true
    }
  }, [activeView, selectedTenantId, tenants])
  useEffect(() => {
    let cancelled = false

    async function loadProducts() {
      const company = tenants.find(
        (tenant) => tenant.id === selectedTenantId,
      )

      if (!company) {
        setProducts([])
        setProductsError('')
        setProductsLoading(false)
        return
      }

      try {
        setProductsLoading(true)
        setProductsError('')

        const response = await fetch(
          `/api/companies/${company.companyId}/products`,
        )

        if (!response.ok) {
          const message = await response.json().catch(() => ({}))
          throw new Error(
            message.message || `Product request failed (${response.status})`,
          )
        }

        const data: {
  products?: ProductApi[]
  branch?: {
    branch_id: number
    branch_code: string
    branch_name: string
  }
} = await response.json()

       if (cancelled) return

setSelectedBranchId(data.branch?.branch_id ?? null)

const loadedProducts: Product[] = (data.products ?? []).map(
          (product) => ({
            id: Number(product.product_id),
            tenantId: company.id,
            name: product.product_name,
            category: product.category || 'Uncategorised',
            sku: product.sku,
            stock: Number(product.quantity_on_hand) || 0,
            price: Number(product.selling_price) || 0,
            taxRate: Number(product.tax_rate) || 0,
            cost: Number(product.cost_price) || 0,
            brand: product.brand || '',
            unitName: product.unit_name || 'piece',
            reorderLevel: Number(product.reorder_level) || 0,
          }),
        )

        setProducts((current) => [
          ...current.filter((product) => product.tenantId !== company.id),
          ...loadedProducts,
        ])
      } catch (error) {
        if (!cancelled) {
          setProductsError(
            error instanceof Error
              ? error.message
              : 'Unable to load products.',
          )
          setProducts((current) =>
            current.filter((product) => product.tenantId !== company.id),
          )
        }
      } finally {
        if (!cancelled) {
          setProductsLoading(false)
        }
      }
    }

    void loadProducts()

    return () => {
      cancelled = true
    }
  }, [tenants, selectedTenantId, productsRefreshKey])

  useEffect(() => {
    let cancelled = false

    async function loadSalesSummary() {
      const company = tenants.find(
        (tenant) => tenant.id === selectedTenantId,
      )

      if (!company || !selectedBranchId) {
        setSalesToday(0)
        setPaymentsReceivedToday(0)
        setSalesSummaryError("")
        return
      }

      try {
        setSalesSummaryLoading(true)
        setSalesSummaryError("")

        const response = await fetch(
          `/api/companies/${company.companyId}/sales-summary?branch_id=${selectedBranchId}`,
        )
        const data = await response.json()

        if (!response.ok) {
          throw new Error(data.message || "Unable to load today's sales.")
        }

        if (!cancelled) {
          setSalesToday(Number(data.completed_sales_value ?? 0))
          setPaymentsReceivedToday(Number(data.payments_received ?? 0))
        }
      } catch (error) {
        if (!cancelled) {
          setSalesSummaryError(
            error instanceof Error
              ? error.message
              : "Unable to load today's sales.",
          )
        }
      } finally {
        if (!cancelled) {
          setSalesSummaryLoading(false)
        }
      }
    }

    void loadSalesSummary()

    return () => {
      cancelled = true
    }
  }, [tenants, selectedTenantId, selectedBranchId, productsRefreshKey])
  const selectedTenant = tenants.find(
    (tenant) => tenant.id === selectedTenantId,
  )

  useEffect(() => {
    if (activeView !== 'integrations' || !selectedTenant) return
    let active = true
    setIntegrationLoading(true)
    fetch(`/api/companies/${selectedTenant.companyId}/integrations`)
      .then(async (response) => {
        const data = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(data.message || 'Unable to load integration settings.')
        if (active) {
          setIntegrationStatus(data.integrations || null)
          if (data.integrations?.mpesa) setMpesaForm((current) => ({ ...current, environment: data.integrations.mpesa.environment, enabled: data.integrations.mpesa.enabled }))
          if (data.integrations?.etims) setEtimsForm((current) => ({ ...current, environment: data.integrations.etims.environment, enabled: data.integrations.etims.enabled }))
        }
      })
      .catch((error) => {
        if (active) setIntegrationError(error instanceof Error ? error.message : 'Unable to load integration settings.')
      })
      .finally(() => { if (active) setIntegrationLoading(false) })
    return () => { active = false }
  }, [activeView, selectedTenant])

  useEffect(() => {
    setIntegrationStatus(null)
    setIntegrationMessage('')
    setIntegrationError('')
    setMpesaForm({ environment: 'SANDBOX', enabled: false, consumer_key: '', consumer_secret: '', short_code: '', passkey: '', party_b: '', transaction_type: 'CustomerPayBillOnline' })
    setEtimsForm({ environment: 'SANDBOX', enabled: false, kra_pin: '', branch_id: '00', device_serial_number: '', integration_token: '' })
  }, [selectedTenant?.companyId])

  useEffect(() => {
    if (mpesaTransactionId === null || !selectedTenant) return
    let active = true
    let timer: ReturnType<typeof setInterval> | undefined
    const checkPayment = async () => {
      try {
        const response = await fetch(
          `/api/companies/${selectedTenant.companyId}/payments/mpesa/${mpesaTransactionId}`,
        )
        const data = await response.json().catch(() => ({}))
        if (!active || !response.ok || !data.transaction) return
        const transaction = data.transaction
        if (transaction.transaction_status === 'COMPLETED') {
          setMpesaTransactionId(null)
          setCart([])
          setEditingDraftId(null)
          setShowPaymentPanel(false)
          setProductsRefreshKey((key) => key + 1)
          setLastSaleMessage(
            `M-Pesa payment confirmed. Receipt: ${transaction.mpesa_receipt_number || 'received'}. ` +
            `Sale ${transaction.sale_number} completed successfully. Stock has been updated.`,
          )
          setAmountGiven('')
        } else if (transaction.transaction_status === 'FAILED' || transaction.transaction_status === 'UNMATCHED') {
          setMpesaTransactionId(null)
          setLastSaleMessage(
            transaction.result_description || 'M-Pesa payment was not confirmed. The saved bill is available to retry.',
          )
        }
      } catch {
        // A temporary polling/network error must not cancel the pending payment.
      }
    }
    void checkPayment()
    timer = setInterval(() => { void checkPayment() }, 3000)
    return () => { active = false; if (timer) clearInterval(timer) }
  }, [mpesaTransactionId, selectedTenant])

  const currency = selectedTenant?.currency || 'KES'

  const tenantProducts = useMemo(
    () => products.filter((product) => product.tenantId === selectedTenantId),
    [products, selectedTenantId],
  )

  const catalog = useMemo(() => {
    const search = query.trim().toLowerCase()

    if (!search) return tenantProducts

    return tenantProducts.filter((product) =>
      [product.name, product.category, product.sku, product.brand].some(
        (value) => value.toLowerCase().includes(search),
      ),
    )
  }, [query, tenantProducts])

  const subtotal = cart.reduce(
    (sum, item) => sum + item.price * item.quantity,
    0,
  )
const tax = cart.reduce((sum, item) => {
  const product = products.find((entry) => entry.id === item.id)

  if (!product || product.taxRate <= 0) {
    return sum
  }

  const lineGross = product.price * item.quantity
  const lineTax = lineGross * product.taxRate / (100 + product.taxRate)

  return sum + lineTax
}, 0)

const total = subtotal
const amountGivenValue = Number(amountGiven) || 0
const changeDue = Math.max(0, amountGivenValue - total)
const cashAmountIsEnough = amountGivenValue >= total
  const lowStockCount = tenantProducts.filter(
    (product) => product.stock > 0 && product.stock <= 5,
  ).length

  const outOfStockCount = tenantProducts.filter(
    (product) => product.stock <= 0,
  ).length

  const inventoryValue = tenantProducts.reduce(
    (sum, product) => sum + product.stock * product.cost,
    0,
  )

  function changeTenant(tenantId: string) {
    setSelectedTenantId(tenantId)
    setCart([])
    setQuery('')
    setLastSaleMessage('')
    setActiveView('sales')
  }

  function addToCart(product: Product) {
    setLastSaleMessage('')

    if (product.stock <= 0) {
      setLastSaleMessage(`${product.name} is out of stock.`)
      return
    }

    const existing = cart.find((item) => item.id === product.id)
    const quantityInCart = existing?.quantity ?? 0

    if (quantityInCart >= product.stock) {
      setLastSaleMessage(
        `Only ${product.stock} unit(s) of ${product.name} are available.`,
      )
      return
    }

    if (existing) {
      setCart((current) =>
        current.map((item) =>
          item.id === product.id
            ? { ...item, quantity: item.quantity + 1 }
            : item,
        ),
      )
    } else {
      setCart((current) => [
        ...current,
        {
          id: product.id,
          name: product.name,
          sku: product.sku,
          price: product.price,
          quantity: 1,
        },
      ])
    }
  }

  function updateQuantity(id: number, delta: number) {
    setLastSaleMessage('')

    setCart((current) =>
      current
        .map((item) => {
          if (item.id !== id) return item

          const product = products.find((entry) => entry.id === id)
          const available = product?.stock ?? 0
          const nextQuantity = item.quantity + delta

          if (nextQuantity > available) {
            setLastSaleMessage(
              `Only ${available} unit(s) are available for this product.`,
            )
            return item
          }

          return { ...item, quantity: Math.max(0, nextQuantity) }
        })
        .filter((item) => item.quantity > 0),
    )
  }


async function saveProduct(event: React.FormEvent<HTMLFormElement>) {
  event.preventDefault()

  if (!selectedTenant || !selectedBranchId) {
    setProductFormError('No company or active branch is selected.')
    setProductFormMessage('')
    return
  }

  const form = event.currentTarget
  const formData = new FormData(form)
  const isEditing = editingProduct !== null

  const payload = {
    branch_id: selectedBranchId,
    sku: String(formData.get('sku') || '').trim(),
    product_name: String(formData.get('product_name') || '').trim(),
    category: String(formData.get('category') || '').trim(),
    brand: String(formData.get('brand') || '').trim(),
    unit_name: String(formData.get('unit_name') || 'piece').trim(),
    cost_price: Number(formData.get('cost_price')),
    selling_price: Number(formData.get('selling_price')),
    tax_rate: Number(formData.get('tax_rate')),
    opening_stock: Number(formData.get('opening_stock')),
    reorder_level: Number(formData.get('reorder_level')),
  }

  try {
    setSavingProduct(true)
    setProductFormError('')
    setProductFormMessage('')

    const url = isEditing
      ? `/api/companies/${selectedTenant.companyId}/products/${editingProduct.id}`
      : `/api/companies/${selectedTenant.companyId}/products`

    const response = await fetch(url, {
      method: isEditing ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })

    const result = await response.json()

    if (!response.ok) {
      throw new Error(
        result.message ||
          (isEditing ? 'Product update failed.' : 'Product registration failed.'),
      )
    }

    setProductFormMessage(
      isEditing
        ? `Product "${payload.product_name}" updated successfully.`
        : `Product "${payload.product_name}" registered successfully.`,
    )

    setShowProductForm(false)
    setEditingProduct(null)
    form.reset()

    // Refresh the catalogue from MySQL.
    const refresh = await fetch(
      `/api/companies/${selectedTenant.companyId}/products`,
    )

    if (!refresh.ok) {
      throw new Error(
        'Product was saved, but the catalogue could not refresh. Please reload the page.',
      )
    }

    const data = await refresh.json()

    setProducts((current) => [
      ...current.filter(
        (product) => product.tenantId !== selectedTenant.id,
      ),
      ...(data.products ?? []).map((product: ProductApi) => ({
        id: Number(product.product_id),
        tenantId: selectedTenant.id,
        name: product.product_name,
        category: product.category || 'Uncategorised',
        sku: product.sku,
        stock: Number(product.quantity_on_hand) || 0,
        price: Number(product.selling_price) || 0,
        cost: Number(product.cost_price) || 0,
        taxRate: Number(product.tax_rate ?? 0),
        brand: product.brand || '',
        unitName: product.unit_name || 'piece',
        reorderLevel: Number(product.reorder_level) || 0,
      })),
    ])
  } catch (error) {
    setProductFormError(
      error instanceof Error
        ? error.message
        : 'Unable to save product.',
    )
  } finally {
    setSavingProduct(false)
  }
}
  async function sendEmployeeInvitation() {
    if (!selectedTenant) {
      setEmployeeError('No company is selected.')
      return
    }

    if (!employeeFullName.trim() || !employeeEmail.trim()) {
      setEmployeeError('Enter the employee name and email address.')
      return
    }

    if (!employeeRoleId) {
      setEmployeeError('Select an employee role.')
      return
    }

    if (employeeBranchIds.length === 0) {
      setEmployeeError('Select at least one branch.')
      return
    }

    setEmployeeSaving(true)
    setEmployeeError('')
    setEmployeeMessage('')

    try {
      const response = await fetch(
        `/api/companies/${selectedTenant.companyId}/employees/invitations`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            full_name: employeeFullName.trim(),
            email: employeeEmail.trim(),
            company_role_id: employeeRoleId,
            branch_ids: employeeBranchIds,
          }),
        },
      )

      const result = await response.json()

      if (!response.ok) {
        throw new Error(result.message || 'Invitation could not be sent.')
      }

      setEmployeeMessage(result.message || 'Invitation sent successfully.')
      setEmployeeFullName('')
      setEmployeeEmail('')
      setEmployeeRoleId(null)
      setEmployeeBranchIds([])
    } catch (error) {
      setEmployeeError(
        error instanceof Error
          ? error.message
          : 'Unable to send employee invitation.',
      )
    } finally {
      setEmployeeSaving(false)
    }
  }
  async function saveCompanyRole() {
  if (!selectedTenant) {
    setRoleError('No company is selected.')
    return
  }

  if (!newRoleName.trim()) {
    setRoleError('Enter a job title.')
    return
  }

  setRoleSaving(true)
  setRoleError('')
  setRoleMessage('')

  const isEditing = editingRoleId !== null

  try {
    const response = await fetch(
      `/api/companies/${selectedTenant.companyId}/employees/roles${
        isEditing ? `/${editingRoleId}` : ''
      }`,
      {
        method: isEditing ? 'PUT' : 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          roleName: newRoleName.trim(),
          description: newRoleDescription.trim(),
          permissionIds: selectedPermissionIds,
        }),
      },
    )

    const result = await response.json()

    if (!response.ok) {
      throw new Error(
        result.message ||
          (isEditing ? 'Unable to update role.' : 'Unable to create role.'),
      )
    }

    setRoleMessage(
      result.message ||
        (isEditing ? 'Role updated successfully.' : 'Role created successfully.'),
    )

    setNewRoleName('')
    setNewRoleDescription('')
    setSelectedPermissionIds([])
    setEditingRoleId(null)
    setShowRoleForm(false)

    const rolesResponse = await fetch(
      `/api/companies/${selectedTenant.companyId}/employees/roles/all`,
    )

    if (!rolesResponse.ok) {
      throw new Error('Role saved, but the role list could not be refreshed.')
    }

    const rolesData = await rolesResponse.json()
    setCompanyRoles(rolesData.roles ?? [])
  } catch (error) {
    setRoleError(
      error instanceof Error ? error.message : 'Unable to save role.',
    )
  } finally {
    setRoleSaving(false)
  }
}
async function startEditingCompanyRole(role: CompanyRole) {
    if (!selectedTenant) {
    setRoleError('No company is selected.')
    return
  }
  setRoleError('')
  setRoleMessage('')
  setNewRoleName(role.role_name)
  setNewRoleDescription(role.description || '')

  try {
    const response = await fetch(
      `/api/companies/${selectedTenant.companyId}/employees/roles/${role.role_id}/permissions`,
    )

    const result = await response.json()

    if (!response.ok) {
      throw new Error(result.message || 'Unable to load role permissions.')
    }

    setSelectedPermissionIds(
      result.permissions.map(
        (permission: RolePermission) => permission.permission_id,
      ),
    )

    setEditingRoleId(role.role_id)
    setShowRoleForm(true)
  } catch (error) {
    setRoleError(
      error instanceof Error ? error.message : 'Unable to edit role.',
    )
  }
}

async function changeCompanyRoleStatus(
  role: CompanyRole,
  action: 'deactivate' | 'reactivate',
) {
  if (!selectedTenant) {
    setRoleError('No company is selected.')
    return
  }

  const actionLabel =
    action === 'deactivate' ? 'deactivate' : 'reactivate'

  const confirmed = window.confirm(
    `Are you sure you want to ${actionLabel} ${role.role_name}?`,
  )

  if (!confirmed) return

  setRoleError('')
  setRoleMessage('')

  try {
    const response = await fetch(
      `/api/companies/${selectedTenant.companyId}/employees/roles/${role.role_id}/${action}`,
      {
        method: 'PATCH',
      },
    )

    const result = await response.json()

    if (!response.ok) {
      throw new Error(
        result.message || `Unable to ${actionLabel} role.`,
      )
    }

    const rolesResponse = await fetch(
      `/api/companies/${selectedTenant.companyId}/employees/roles/all`,
    )

    if (!rolesResponse.ok) {
      throw new Error('Status changed, but the role list could not refresh.')
    }

    const rolesData = await rolesResponse.json()
    setCompanyRoles(rolesData.roles ?? [])

    setRoleMessage(
      result.message || `Role ${action}d successfully.`,
    )
  } catch (error) {
    setRoleError(
      error instanceof Error
        ? error.message
        : `Unable to ${actionLabel} role.`,
    )
  }
}

  function clearCart() {
    setCart([])
    setLastSaleMessage('')
  }


  
  async function prepareBill() {
    if (!selectedTenant || !selectedBranchId) {
      setLastSaleMessage('Select a registered company and branch first.')
      return
    }

    if (cart.length === 0) {
      setLastSaleMessage('Add at least one product before preparing a bill.')
      return
    }

    try {
      setLastSaleMessage('Preparing bill...')

      const response = await fetch(
  editingDraftId !== null
    ? `/api/companies/${selectedTenant.companyId}/bills/${editingDraftId}`
    : `/api/companies/${selectedTenant.companyId}/bills`,
  {
    method: editingDraftId !== null ? 'PUT' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
  branch_id: selectedBranchId,
  customer_name: customerName.trim() || null,
  customer_phone: customerPhone.trim() || null,
  items: cart.map((item) => ({
    product_id: Number(item.id),
    quantity: item.quantity,
  })),
}),
        },
      )

      const data = await response.json().catch(() => ({}))

      if (!response.ok) {
        throw new Error(
          data.message || `Unable to prepare bill (${response.status}).`,
        )
      }
setCart([])
setEditingDraftId(null)
void loadDraftBills()

setLastSaleMessage(
  `Draft saved: ${data.sale_number}. Total: ${formatMoney(Number(data.total_amount), currency)}. Stock has not been deducted. Cart cleared for the next customer.`,
)
    } catch (error) {
      setLastSaleMessage(
        error instanceof Error
          ? error.message
          : 'Unable to prepare bill. Please try again.',
      )
    }
  }

 
async function handlePayment() {
  if (!selectedTenant || !selectedBranchId) {
    setLastSaleMessage('Select a company and branch first.')
    return
  }

  if (cart.length === 0) {
    setLastSaleMessage('Add at least one product before checkout.')
    return
  }

  if (mpesaTransactionId !== null) {
    setLastSaleMessage('An M-Pesa payment is already awaiting confirmation for this bill.')
    return
  }
  if (paymentMethod === 'M-Pesa' && !customerPhone.trim()) {
    setLastSaleMessage('Enter the customer phone number to send an M-Pesa prompt.')
    return
  }
if (paymentMethod === 'Cash' && !cashAmountIsEnough) {
  setLastSaleMessage('Amount given must be at least the total due.')
  return
}
  if (processingPayment) return

  setProcessingPayment(true)

  try {
    setLastSaleMessage('Saving bill before checkout...')

    const existingSaleId = editingDraftId
    const draftUrl =
      existingSaleId !== null
        ? `/api/companies/${selectedTenant.companyId}/bills/${existingSaleId}`
        : `/api/companies/${selectedTenant.companyId}/bills`

    const draftResponse = await fetch(draftUrl, {
      method: existingSaleId !== null ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
  branch_id: selectedBranchId,
  customer_name: customerName.trim() || null,
  customer_phone: customerPhone.trim() || null,
  items: cart.map((item) => ({
    product_id: Number(item.id),
    quantity: item.quantity,
  })),
}),
    })

    const draftData = await draftResponse.json().catch(() => ({}))

    if (!draftResponse.ok) {
      throw new Error(
        draftData.message || draftData.error || 'Unable to save the bill.',
      )
    }

    const saleId =
      existingSaleId !== null
        ? existingSaleId
        : Number(draftData.sale_id)

    if (!Number.isInteger(saleId) || saleId <= 0) {
      throw new Error('The saved bill did not return a valid sale ID.')
    }

    // Preserve the draft so the cashier can retry if checkout fails.
    setEditingDraftId(saleId)

    if (paymentMethod === 'M-Pesa') {
      setLastSaleMessage('Sending M-Pesa payment prompt...')
      const stkResponse = await fetch(
        `/api/companies/${selectedTenant.companyId}/bills/${saleId}/payments/mpesa/stk-push`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone: customerPhone.trim() }),
        },
      )
      const stkData = await stkResponse.json().catch(() => ({}))
      if (!stkResponse.ok) throw new Error(stkData.message || 'Unable to send the M-Pesa prompt.')
      setMpesaTransactionId(Number(stkData.transaction_id))
      setLastSaleMessage(stkData.message || 'M-Pesa prompt sent. Waiting for customer confirmation...')
      return
    }

    setLastSaleMessage('Bill saved. Completing checkout...')

    const checkoutResponse = await fetch(
      `/api/companies/${selectedTenant.companyId}/bills/${saleId}/checkout`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payment_method: paymentMethod.toUpperCase(),
        }),
      },
    )

    const checkoutData = await checkoutResponse.json().catch(() => ({}))

    if (!checkoutResponse.ok) {
      throw new Error(
        checkoutData.error ||
          checkoutData.message ||
          'Checkout failed. Your saved bill is available to retry.',
      )
    }

    const saleNumber =
      checkoutData.sale_number || draftData.sale_number || `Sale ${saleId}`

    const amount = Number(
      checkoutData.total_amount ?? draftData.total_amount ?? total,
    )

    setCart([])
    setEditingDraftId(null)
    setShowPaymentPanel(false)
    setProductsRefreshKey((key) => key + 1)
    void loadDraftBills()

    setLastSaleMessage(
      `Sale ${saleNumber} completed successfully. ` +
        `Payment: ${paymentMethod}. Total: ${formatMoney(amount, currency)}. ` +
        'Stock has been updated.',
    )
    setAmountGiven('')
  } catch (error) {
    setLastSaleMessage(
      error instanceof Error
        ? error.message
        : 'Checkout failed. Please verify the bill before retrying.',
    )
    } finally {
    setProcessingPayment(false)
  }
}

if (!authChecked) {
  return (
    <div className="login-page">
      <h1>OCHITECH POS</h1>
      <p>Checking your session...</p>
    </div>
  )
}
if (authMode === 'employee-pin') {
  return (
    <div className="employee-pin-page">
      <div className="employee-brand">
        <h1>OCHITECH POS</h1>
        <p>EMPLOYEE ACCESS</p>
      </div>

      <main className="employee-pin-content">
        <h2>Who is signing in?</h2>

        {pinEmployeesLoading && (
          <p>Loading employees...</p>
        )}

        {!pinEmployeesLoading && pinEmployees.length === 0 && (
          <p>No employees with active PIN accounts were found.</p>
        )}

        {!pinEmployeesLoading && pinEmployees.length > 0 && (
          <div className="employee-profile-grid">
            {pinEmployees.map((employee) => (
              <button
                key={employee.user_id}
                type="button"
                className={
                  selectedPinEmployee === String(employee.user_id)
                    ? 'employee-profile-card selected'
                    : 'employee-profile-card'
                }
                aria-pressed={
                  selectedPinEmployee === String(employee.user_id)
                }
                onClick={() => {
                  setSelectedPinEmployee(String(employee.user_id))
                  setEmployeePin('')
                  setPinLoginError('')
                }}
              >
                <span className="employee-profile-avatar">
                  {employee.full_name
                    .trim()
                    .split(/\s+/)
                    .slice(0, 2)
                    .map((part) => part.charAt(0).toUpperCase())
                    .join('')}
                </span>
                <span className="employee-profile-name">
                  {employee.full_name}
                </span>
                <span className="employee-profile-role">
                  {employee.company_role_name}
                </span>
              </button>
            ))}
          </div>
        )}

        {selectedPinEmployee && (
          <section className="employee-pin-panel">
            <p>
              Enter PIN for{' '}
              <strong>
                {pinEmployees.find(
                  (employee) =>
                    String(employee.user_id) === selectedPinEmployee
                )?.full_name}
              </strong>
            </p>

            <div className="employee-pin-indicators" aria-label="PIN entry progress">
              {[0, 1, 2, 3].map((index) => (
                <span
                  key={index}
                  className={
                    index < employeePin.length
                      ? 'employee-pin-indicator filled'
                      : 'employee-pin-indicator'
                  }
                />
              ))}
            </div>

            <div className="employee-keypad">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                <button
                  key={digit}
                  type="button"
                  disabled={employeePin.length >= 4 || pinLoginLoading}
                  onClick={() => {
                    setEmployeePin((current) => (current + digit).slice(0, 4))
                    setPinLoginError('')
                  }}
                >
                  {digit}
                </button>
              ))}

              <button
                type="button"
                disabled={pinLoginLoading}
                onClick={() => {
                  setEmployeePin('')
                  setPinLoginError('')
                }}
              >
                Clear
              </button>

              <button
                type="button"
                disabled={employeePin.length >= 4 || pinLoginLoading}
                onClick={() => {
                  setEmployeePin((current) => (current + '0').slice(0, 4))
                  setPinLoginError('')
                }}
              >
                0
              </button>

              <button
                type="button"
                aria-label="Delete last PIN digit"
                disabled={!employeePin || pinLoginLoading}
                onClick={() => {
                  setEmployeePin((current) => current.slice(0, -1))
                  setPinLoginError('')
                }}
              >
                ⌫
              </button>
            </div>

            <button
              type="button"
              className="employee-pin-submit"
              onClick={() => void handleEmployeePinLogin()}
              disabled={employeePin.length !== 4 || pinLoginLoading}
            >
              {pinLoginLoading ? 'Signing in...' : 'Sign in'}
            </button>
          </section>
        )}

        {pinLoginError && (
          <p role="alert" className="employee-pin-error">
            {pinLoginError}
          </p>
        )}

        <button
          type="button"
          className="employee-owner-access"
          onClick={() => void handleLogout()}
        >
          Full Terminal Sign Out
        </button>
      </main>
    </div>
  )
}
if (!authenticatedUser) {
if (authMode === 'reset') {
  return (
    <div className="login-page">
      <h1>OCHITECH POS</h1>
      <h2>Reset your password</h2>

      {resetTokenStatus === 'success' && (
        <>
          <h3>Password reset successful</h3>
          <p role="status">
            {authMessage || 'Your password has been changed successfully. Please sign in using your new password.'}
          </p>
          <button
            type="button"
            onClick={() => {
              setAuthMode('login')
              setAuthMessage('')
              setResetToken('')
              setNewPassword('')
              setConfirmNewPassword('')
            }}
          >
            Continue to sign in
          </button>
        </>
      )}

      {resetTokenStatus === 'checking' && (
        <p>Checking your password reset link...</p>
      )}

      {resetTokenStatus === 'invalid' && (
        <>
          <p role="alert">
            This reset link is invalid, expired, or already used.
            Please request a new password reset link.
          </p>
        </>
      )}

      {resetTokenStatus === 'error' && (
        <p role="alert">
          Unable to verify your reset link right now.
          Please try again later.
        </p>
      )}
{resetTokenStatus === 'valid' && (
  <>
    <p>Create a new password for your account.</p>

    <form onSubmit={handleResetPassword}>
<label htmlFor="new-password">New password</label>

<div className="password-input-wrapper">
  <input
    id="new-password"
    type={showNewPassword ? 'text' : 'password'}
    value={newPassword}
    onChange={(event) => setNewPassword(event.target.value)}
    autoComplete="new-password"
    minLength={12}
    maxLength={128}
    required
  />

  <button
    type="button"
    className="password-toggle"
    onClick={() => setShowNewPassword(!showNewPassword)}
    aria-label={showNewPassword ? 'Hide password' : 'Show password'}
  >
    {showNewPassword ? (
  <svg viewBox="0 0 24 24" width="20" height="20"
    fill="none" stroke="currentColor" strokeWidth="2"
    strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 3l18 18" />
    <path d="M10.6 10.6a2 2 0 002.8 2.8" />
    <path d="M9.9 5.2A10.8 10.8 0 0112 5c5 0 9 7 9 7a15 15 0 01-3 3.9" />
    <path d="M6.6 6.6C4.3 8.1 3 12 3 12s4 7 9 7a10.8 10.8 0 004.1-.8" />
  </svg>
) : (
  <svg viewBox="0 0 24 24" width="20" height="20"
    fill="none" stroke="currentColor" strokeWidth="2"
    strokeLinecap="round" strokeLinejoin="round">
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
)}
  </button>
</div>
<label htmlFor="confirm-new-password">
  Confirm new password
</label>

<div className="password-input-wrapper">
  <input
    id="confirm-new-password"
    type={showConfirmNewPassword ? 'text' : 'password'}
    value={confirmNewPassword}
    onChange={(event) => setConfirmNewPassword(event.target.value)}
    autoComplete="new-password"
    minLength={12}
    maxLength={128}
    required
  />

  <button
    type="button"
    className="password-toggle"
    onClick={() =>
      setShowConfirmNewPassword(!showConfirmNewPassword)
    }
    aria-label={
      showConfirmNewPassword ? 'Hide password' : 'Show password'
    }
  >
    {showConfirmNewPassword ? (
  <svg viewBox="0 0 24 24" width="20" height="20"
    fill="none" stroke="currentColor" strokeWidth="2"
    strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 3l18 18" />
    <path d="M10.6 10.6a2 2 0 002.8 2.8" />
    <path d="M9.9 5.2A10.8 10.8 0 0112 5c5 0 9 7 9 7a15 15 0 01-3 3.9" />
    <path d="M6.6 6.6C4.3 8.1 3 12 3 12s4 7 9 7a10.8 10.8 0 004.1-.8" />
  </svg>
) : (
  <svg viewBox="0 0 24 24" width="20" height="20"
    fill="none" stroke="currentColor" strokeWidth="2"
    strokeLinecap="round" strokeLinejoin="round">
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
)}
  </button>
</div>

            {authMessage && <p role="alert">{authMessage}</p>}

            <button
              type="submit"
              disabled={authActionLoading}
            >
              {authActionLoading ? 'Resetting...' : 'Reset password'}
            </button>
          </form>
        </>
      )}

      {resetTokenStatus !== 'success' && (
        <button
          type="button"
          onClick={() => {
            setAuthMode('login')
            setAuthMessage('')
            setResetToken('')
            setNewPassword('')
            setConfirmNewPassword('')
          }}
        >
          Back to sign in
        </button>
      )}
    </div>
  )
}
if (authMode === 'invite') {
  return (
    <div className="login-page">
      <h1>OCHITECH POS</h1>
      <h2>Activate your employee account</h2>

      {invitationStatus === 'checking' && (
        <p>Verifying your invitation...</p>
      )}

      {invitationStatus === 'invalid' && (
        <p role="alert">
          This invitation is invalid, expired, or already used.
          Please contact your company administrator.
        </p>
      )}

      {invitationStatus === 'error' && (
        <p role="alert">
          Unable to verify your invitation. Please try again later.
        </p>
      )}

      {invitationStatus === 'valid' && invitationDetails && (
        <>
          <p>Welcome, {invitationDetails.full_name}.</p>
          <p>Company: {invitationDetails.company_name}</p>
          <p>Role: {invitationDetails.role_name}</p>
          <p>Email: {invitationDetails.email}</p>

          <form onSubmit={handleAcceptInvitation}>
            <label htmlFor="invitation-password">Create password</label>
            <input
              id="invitation-password"
              type="password"
              value={invitationPassword}
              onChange={(event) => setInvitationPassword(event.target.value)}
              minLength={12}
              maxLength={128}
              autoComplete="new-password"
              required
            />

            <label htmlFor="invitation-confirm-password">
              Confirm password
            </label>
            <input
              id="invitation-confirm-password"
              type="password"
              value={invitationConfirmPassword}
              onChange={(event) =>
                setInvitationConfirmPassword(event.target.value)
              }
              minLength={12}
              maxLength={128}
              autoComplete="new-password"
              required
            />

            <label htmlFor="invitation-pin">Create 4-digit cashier PIN</label>
            <input
              id="invitation-pin"
              type="password"
              inputMode="numeric"
              pattern="[0-9]{4}"
              maxLength={4}
              value={invitationPin}
              onChange={(event) =>
                setInvitationPin(event.target.value.replace(/\D/g, '').slice(0, 4))
              }
              required
            />

            {authMessage && <p role="alert">{authMessage}</p>}

            <button type="submit" disabled={authActionLoading}>
              {authActionLoading ? 'Activating...' : 'Activate account'}
            </button>
          </form>
        </>
      )}
    </div>
  )
}
  if (authMode === 'forgot') {
    return (
    <div className="login-page">
      <h1>OCHITECH POS</h1>
      <h2>Forgot your password?</h2>
      <p>Enter your company code and registered email address.</p>

      <form onSubmit={handleForgotPassword}>
        <label htmlFor="forgot-company-code">Company code</label>
        <input
          id="forgot-company-code"
          value={loginCompanyCode}
          onChange={(event) => setLoginCompanyCode(event.target.value)}
          required
        />

        <label htmlFor="forgot-email">Registered email</label>
        <input
          id="forgot-email"
          type="email"
          value={loginEmail}
          onChange={(event) => setLoginEmail(event.target.value)}
          required
        />

        {authMessage && <p role="status">{authMessage}</p>}

        <button type="submit" disabled={authActionLoading}>
          {authActionLoading ? 'Sending...' : 'Send reset link'}
        </button>
      </form>

      <button
        type="button"
        onClick={() => {
          setAuthMode('login')
          setAuthMessage('')
        }}
      >
        Back to sign
              </button>
    </div>
  )
}
return (
  <div className="login-page">
    <h1>OCHITECH POS</h1>
    <p className="login-subtitle">Business Management System</p>
    <p>Sign in to continue</p>
      <form onSubmit={handleLogin}>
        {savedAccounts.length > 0 && (
          <div>
            <label htmlFor="saved-account">Saved account</label>
            <select
              id="saved-account"
              value={selectedSavedAccount ?? ''}
              onChange={(event) => {
                const key = event.target.value
                setSelectedSavedAccount(key)

                const account = savedAccounts.find(
                  (item) => `${item.companyCode}:${item.email}` === key,
                )

                if (account) {
                  setLoginEmail(account.email)
                  setLoginCompanyCode(account.companyCode)
                }
              }}
            >
              <option value="">Use another account</option>
              {savedAccounts.map((account) => {
                const key = `${account.companyCode}:${account.email}`
                return (
                  <option key={key} value={key}>
                    {account.fullName} — {account.companyRoleName || "Employee"} — {account.companyName} — {account.email}
                  </option>
                )
              })}
            </select>
          </div>
        )}

        {!selectedSavedAccount && (
          <div>
            <label htmlFor="company-code">Company code</label>
            <input
              id="company-code"
              value={loginCompanyCode}
              onChange={(event) => setLoginCompanyCode(event.target.value)}
              required
            />

            <label htmlFor="login-email">Email</label>
            <input
              id="login-email"
              type="email"
              value={loginEmail}
              onChange={(event) => setLoginEmail(event.target.value)}
              required
            />
          </div>
        )}
<label htmlFor="login-password">Password</label>

<div className="password-input-wrapper">
  <input
    id="login-password"
    type={showLoginPassword ? 'text' : 'password'}
    value={loginPassword}
    onChange={(event) => setLoginPassword(event.target.value)}
    autoComplete="current-password"
    required
  />

  <button
    type="button"
    className="password-toggle"
    onClick={() => setShowLoginPassword(!showLoginPassword)}
    aria-label={showLoginPassword ? 'Hide password' : 'Show password'}
  >
    {showLoginPassword ? (
  <svg viewBox="0 0 24 24" width="20" height="20"
    fill="none" stroke="currentColor" strokeWidth="2"
    strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 3l18 18" />
    <path d="M10.6 10.6a2 2 0 002.8 2.8" />
    <path d="M9.9 5.2A10.8 10.8 0 0112 5c5 0 9 7 9 7a15 15 0 01-3 3.9" />
    <path d="M6.6 6.6C4.3 8.1 3 12 3 12s4 7 9 7a10.8 10.8 0 004.1-.8" />
  </svg>
) : (
  <svg viewBox="0 0 24 24" width="20" height="20"
    fill="none" stroke="currentColor" strokeWidth="2"
    strokeLinecap="round" strokeLinejoin="round">
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
)}
  </button>
</div>

        {loginError && <p role="alert">{loginError}</p>}

        <button type="submit" disabled={loginLoading}>
          {loginLoading ? 'Signing in...' : 'Sign in'}
        </button>
      </form>
      <button
  type="button"
  onClick={() => {
    setAuthMode('forgot')
    setAuthMessage('')
    setLoginError('')
  }}
>
  Forgot password?
</button>
    </div>
  )
}

return(
  <div className="app-shell">
    <aside className="sidebar">
      <div className="profile-menu-container" ref={profileMenuRef}>
  <button
    type="button"
    className="brand-block profile-trigger"
    onClick={() => setIsProfileMenuOpen((open) => !open)}
    aria-expanded={isProfileMenuOpen}
    aria-label="Open account menu"
  >
    <div className="brand-mark">O</div>
    <div>
      <p className="eyebrow">Business systems</p>
      <h2>Ochitech POS</h2>
    </div>
  </button>
  {isProfileMenuOpen && (
  <div className="profile-dropdown">
    <div className="profile-details">
      <strong>{authenticatedUser.full_name}</strong>
<span>{authenticatedUser.company_role_name}</span>
<span>{authenticatedUser.email}</span>
<span>{authenticatedUser.company_name}</span>
    </div>

<div className="profile-divider" />

{authenticatedUser.is_company_owner && (
  <button
    type="button"
    className="profile-logout"
    onClick={() => void handleTerminalActivation()}
    disabled={terminalActivationLoading}
  >
    Switch to Employee Sign-in
  </button>
)}

<button
  type="button"
  className="profile-logout"
  onClick={() => void handleLogout()}
>
  Sign out
</button>
  </div>
)}
</div>
        <nav className="nav">
          {navItems
  .filter(
    (item) =>
      (item.id !== 'employees' && item.id !== 'integrations') ||
      authenticatedUser?.is_company_owner === true
  )
  .map((item) => (
            <button
              key={item.id}
              type="button"
              className={
                activeView === item.id ? 'nav-item active' : 'nav-item'
              }
              onClick={() => setActiveView(item.id)}
            >
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="tenant-panel">
          <p className="panel-label">Select business</p>

          {companiesLoading && <p>Loading registered companies...</p>}

          {!companiesLoading && companiesError && (
            <p role="alert">Could not load companies: {companiesError}</p>
          )}

          {!companiesLoading && !companiesError && tenants.length === 0 && (
            <p>No active companies are registered yet.</p>
          )}

          {!companiesLoading &&
            !companiesError &&
            tenants.map((tenant) => (
              <button
                key={tenant.id}
                type="button"
                className={
                  selectedTenantId === tenant.id
                    ? 'tenant-card selected'
                    : 'tenant-card'
                }
                onClick={() => changeTenant(tenant.id)}
              >
                <div>
                  <strong>{tenant.name}</strong>
                  <span>{tenant.city}</span>
                </div>
                <em>{tenant.status}</em>
              </button>
            ))}
        </div>

      </aside>

      <main className="main-panel">
        <header className="topbar">
          <div>
            <p className="eyebrow">Operations overview</p>
            <h1>
              {companiesLoading
                ? 'Loading companies...'
                : selectedTenant?.name ?? 'No registered company'}
            </h1>
            <p>
              {selectedTenant
                ? `${selectedTenant.city} · ${selectedTenant.channel}`
                : companiesError
                  ? 'Company information is unavailable.'
                  : 'Register an active company to get started.'}
            </p>
          </div>

          <div className="topbar-actions">
            <div className="chip success">
              {selectedTenant?.status ?? 'Unavailable'}
            </div>
            {authenticatedUser?.auth_method === 'employee_pin' && (
              <button
                type="button"
                className="profile-logout"
                onClick={() => void handleSwitchUser()}
              >
                Switch User
              </button>
            )}

            <button
              type="button"
              className="primary-button"
              disabled={!selectedTenant}
              onClick={() => {
                setActiveView('sales')
                setLastSaleMessage('')
              }}
            >
              New sale
            </button>
          </div>
        </header>

        {selectedTenant && (
          <>
            <section className="metrics-grid">
              <article className="metric-card">
                <span>Completed sales today</span>
                <strong>
                  {salesSummaryLoading
                    ? "Loading..."
                    : formatMoney(salesToday, currency)}
                </strong>
                <small>
                  {salesSummaryError
                    ? salesSummaryError
                    : "Completed bills for today"}
                </small>
              </article>

              <article className="metric-card">
                <span>Products</span>
                <strong>{tenantProducts.length}</strong>
                <small>Registered products</small>
              </article>

              <article className="metric-card">
                <span>Low-stock items</span>
                <strong>{lowStockCount}</strong>
                <small>5 units or fewer</small>
              </article>

              <article className="metric-card">
                <span>Inventory at cost</span>
                <strong>{formatMoney(inventoryValue, currency)}</strong>
                <small>{outOfStockCount} out of stock</small>
              </article>
            </section>

            {activeView === 'sales' && (
              <section className="workspace-grid">
                <div className="catalog-panel">
                  <div className="panel-header">
                    <div>
                      <p className="eyebrow">Product catalogue</p>
                      <h3>Auto spare parts</h3>
                    </div>

                    <input
                      type="search"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      placeholder="Search name, SKU, brand..."
                      aria-label="Search spare parts"
                    />
                  </div>

                  <div className="catalog-grid">
                    {catalog.map((product) => {
                      const status = getStockStatus(product.stock)

                      return (
                        <article key={product.id} className="product-card">
                          <div className="product-header">
                            <span
                              className={`status ${status
                                .toLowerCase()
                                .replace(/\s+/g, '-')}`}
                            >
                              {status}
                            </span>
                            <span className="sku">{product.sku}</span>
                          </div>

                          <h4>{product.name}</h4>
                          <p>{product.brand}</p>

                          <div className="meta-row">
                            <span>{product.category}</span>
                          </div>

                          <div className="price-row">
                            <strong>{formatMoney(product.price, currency)}</strong>
                            <small>{product.stock} in stock</small>
                          </div>

                          <button
                            type="button"
                            className="add-button"
                            disabled={product.stock <= 0}
                            onClick={() => addToCart(product)}
                          >
                            {product.stock <= 0 ? 'Out of stock' : 'Add to sale'}
                          </button>
                        </article>
                      )
                    })}

                    {catalog.length === 0 && (
                      <div className="empty-state">
                        <h4>No matching products</h4>
                        <p>Try another product name, SKU, category, or brand.</p>
                      </div>
                    )}
                  </div>
                </div>

                <aside className="cart-panel">
                  <div className="panel-header cart-header">
                    <div>
                      <p className="eyebrow">Cashier checkout</p>
                      <h3>Current sale</h3>
                    </div>
                    <span className="pill">
                      {cart.reduce((sum, item) => sum + item.quantity, 0)} units
                    </span>
                  </div>
<div className="customer-details">
  <h4>Customer Details</h4>

  <label htmlFor="customerName">Customer Name</label>
  <input
    id="customerName"
    type="text"
    value={customerName}
    onChange={(e) => setCustomerName(e.target.value)}
    placeholder="Enter customer name"
  />

  <label htmlFor="customerPhone">Phone Number</label>
  <input
    id="customerPhone"
    type="tel"
    value={customerPhone}
    onChange={(e) => setCustomerPhone(e.target.value)}
    placeholder="Enter customer phone number"
  />
</div>
                  <div className="cart-list">
                    {cart.map((item) => (
                      <div key={item.id} className="cart-item">
                        <div>
                          <strong>{item.name}</strong>
                          <small>
                            {item.sku} · {formatMoney(item.price, currency)} each
                          </small>
                        </div>

                        <div className="qty-control">
                          <button
                            type="button"
                            aria-label={`Reduce ${item.name} quantity`}
                            onClick={() => updateQuantity(item.id, -1)}
                          >
                            −
                          </button>
                          <span>{item.quantity}</span>
                          <button
                            type="button"
                            aria-label={`Increase ${item.name} quantity`}
                            onClick={() => updateQuantity(item.id, 1)}
                          >
                            +
                          </button>
                        </div>
                      </div>
                    ))}

                    {cart.length === 0 && (
                      <div className="empty-state">
                        <h4>Your cart is empty</h4>
                        <p>Add a spare part from the catalogue to begin.</p>
                      </div>
                    )}
                  </div>

                  <div className="totals">
                    <div>
                      <span>Subtotal</span>
                      <strong>{formatMoney(subtotal, currency)}</strong>
                    </div>
                    <div>
                      <span>VAT </span>
                      <strong>{formatMoney(tax, currency)}</strong>
                    </div>
                    <div className="grand-total">
                      <span>Total</span>
                      <strong>{formatMoney(total, currency)}</strong>
                    </div>
                  </div>

<div className="payment-section">
  <p className="panel-label">Payment method</p>
  <div className="payment-row">
    {['Cash', 'Card', 'M-Pesa'].map((method) => (
      <button
        key={method}
        type="button"
        className={
          paymentMethod === method
            ? 'secondary-button selected'
            : 'secondary-button'
        }
        onClick={() => setPaymentMethod(method)}
      >
        {method}
      </button>
    ))}
  </div>
{!showPaymentPanel && (
  <div className="cart-actions">
    <button
      type="button"
      className="secondary-button"
      onClick={prepareBill}
      disabled={!selectedTenant || !selectedBranchId || cart.length === 0}
    >
      Draft Bill
    </button>

    <button
      type="button"
      className="primary-button checkout-button"
      onClick={() => setShowPaymentPanel(true)}
      disabled={!selectedTenant || !selectedBranchId || cart.length === 0}
    >
      Complete Payment
    </button>

    <button
      type="button"
      className="text-button"
      onClick={clearCart}
      disabled={cart.length === 0}
    >
      Clear cart
    </button>
  </div>
)}
  {lastSaleMessage && (
    <p className="feedback-message" role="status">
      {lastSaleMessage}
    </p>
  )}
  {showPaymentPanel && (
  <div className="payment-panel">
    <h4>Complete Payment</h4>
    <p>Total due: {formatMoney(total, currency)}</p>
{paymentMethod === 'Cash' && (
  <>
    <label className="cash-amount-field">
      Amount Given (KES)
      <input
        type="number"
        min="0"
        step="0.01"
        value={amountGiven}
        onChange={(event) => {
  setAmountGiven(event.target.value)
  if (Number(event.target.value) >= total) {
    setLastSaleMessage('')
  }
}}
        placeholder="Enter amount received"
      />
    </label>
    <p>Change Due: {formatMoney(changeDue, currency)}</p>
  </>
)}
    <button
      type="button"
      className="text-button"
      onClick={() => setShowPaymentPanel(false)}
      disabled={processingPayment || (paymentMethod === 'Cash' && !cashAmountIsEnough)}
    >
      Back to cart
    </button>
{paymentMethod === 'M-Pesa' && (
  <p className="helper-text">
    An STK Push will be sent to the customer's phone. The sale and stock will only be completed after Safaricom confirms payment.
  </p>
)}
<button
  type="button"
  className="primary-button checkout-button"
  onClick={handlePayment}
  disabled={processingPayment || mpesaTransactionId !== null || (paymentMethod === 'Cash' && !cashAmountIsEnough) || (paymentMethod === 'M-Pesa' && !customerPhone.trim())}
>
  {processingPayment ? 'Processing...' : paymentMethod === 'M-Pesa' ? 'Send M-Pesa Prompt' : 'Confirm Payment'}
</button>
  </div>
)}
</div>
                </aside>
              </section>
            )}

            {activeView === 'inventory' && (
              <section className="catalog-panel full-panel">
               
<div className="panel-header">
  <div>
    <p className="eyebrow">Live stock control</p>
    <h3>Inventory management</h3>
  </div>

  <div className="header-actions">
    <button
      type="button"
      onClick={() => {
        setProductFormError('')
        setProductFormMessage('')
        setShowProductForm((current) => !current)
      }}
      disabled={!selectedTenant || !selectedBranchId}
    >
      {showProductForm ? 'Close form' : '+ Add product'}
    </button>

    <input
      type="search"
      value={query}
      onChange={(event) => setQuery(event.target.value)}
      placeholder="Search inventory..."
      aria-label="Search inventory"
    />
  </div>
</div>

                

{productFormMessage && (
  <p className="success-message" role="status">
    {productFormMessage}
  </p>
)}
{productsLoading && (
  <p className="helper-text">Loading products...</p>
)}
{productsError && (
  <p className="error-message" role="alert">
    {productsError}
  </p>
)}
{productFormError && (
  <p className="error-message" role="alert">
    {productFormError}
  </p>
)}

{showProductForm && (
  <form className="product-form" onSubmit={saveProduct}>
    <h4>{editingProduct ? 'Edit product' : 'Register a new product'}</h4>
    <div className="product-form-grid">
      <label>Product name *<input name="product_name" defaultValue={editingProduct?.name ?? ''} required /></label>
      <label>SKU / Product code *<input name="sku" defaultValue={editingProduct?.sku ?? ''} required /></label>
      <label>Category<input name="category" defaultValue={editingProduct?.category ?? ''} /></label>
      <label>Brand<input name="brand" defaultValue={editingProduct?.brand ?? ''} /></label>
      <label>Unit<input name="unit_name" defaultValue={editingProduct?.unitName ?? "piece"} required /></label>
      <label>Cost price (KSh) *<input name="cost_price" type="number" min="0" step="0.01" defaultValue={editingProduct?.cost ?? 0} required /></label>
      <label>Selling price (KSh) *<input name="selling_price" type="number" min="0" step="0.01" defaultValue={editingProduct?.price ?? 0} required /></label>
      <label>Tax rate (%) *<input name="tax_rate" type="number" min="0" max="100" step="0.01" defaultValue={editingProduct?.taxRate ?? 16} required /></label>
      <label>Opening stock *<input name="opening_stock" type="number" min="0" step="0.001" defaultValue="0" required readOnly={Boolean(editingProduct)} /></label>
      <label>Reorder level *<input name="reorder_level" type="number" min="0" step="0.001" defaultValue={editingProduct?.reorderLevel ?? 0} required /></label>
    </div>
    <div className="form-actions">
      <button type="submit" disabled={savingProduct}>{savingProduct ? 'Saving...' : 'Save product'}</button>
      <button type="button" onClick={() => { setShowProductForm(false); setEditingProduct(null) }} disabled={savingProduct}>Cancel</button>
    </div>
  </form>
)}
<div className="inventory-list"></div>

                <div className="inventory-list">
                  <div className="inventory-row inventory-heading">
                    <span>Product</span>
                    <span>SKU</span>
                    <span>Cost</span>
                    <span>Selling price</span>
                    <span>Stock</span>
                    <span>Status</span>
                  </div>

                  {catalog.map((product) => {
                    const status = getStockStatus(product.stock)

                    return (
                      <div className="inventory-row" key={product.id}>
                        <span>
                          <strong>{product.name}</strong>
                          <small>{product.category}</small>
                        </span>
                        <span>{product.sku}</span>
                        <span>{formatMoney(product.cost, currency)}</span>
                        <span>{formatMoney(product.price, currency)}</span>
                        <span>{product.stock}</span>
                        <span
                          className={`status ${status
                            .toLowerCase()
                            .replace(/\s+/g, '-')}`}
                        >
                          {status}
                        </span>
                                             <span>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingProduct(product)
                              setProductFormError('')
                              setProductFormMessage('')
                              setShowProductForm(true)
                            }}
                          >
                            Edit
                          </button>
                        </span>
                      </div>
                    )
                  })}

                  {catalog.length === 0 && (
                    <p className="empty-state">
                      No inventory items match your search.
                    </p>
                  )}
                </div>

                <p className="helper-text">
                  Demo stock changes are held in memory and reset on page
                  reload. Purchases and stock adjustments are not connected yet.
                </p>
              </section>
            )}
{activeView === 'drafts' && (
  <section className="catalog-panel full-panel">
    <div className="panel-header">
      <div>
        <p className="eyebrow">Saved bills</p>
        <h3>Draft Bills</h3>
      </div>

      <button
        type="button"
        onClick={() => void loadDraftBills()}
        disabled={draftBillsLoading}
      >
        {draftBillsLoading ? 'Loading...' : 'Refresh'}
      </button>
    </div>

    {draftBillsError && (
      <p className="error-message" role="alert">
        {draftBillsError}
      </p>
    )}

    {draftBillsLoading && (
      <p className="helper-text">Loading draft bills...</p>
    )}

    {!draftBillsLoading && !draftBillsError && draftBills.length === 0 && (
      <div className="empty-state">
        <h4>No draft bills found</h4>
        <p>Prepared bills will appear here.</p>
      </div>
    )}

    {!draftBillsLoading && draftBills.length > 0 && (
      <div className="draft-bills-list">
<div className="draft-bills-table draft-bills-heading">
  <span>Bill number</span>
  <span>Date</span>
  <span>Status</span>
  <span>Total</span>
  <span>Action</span>
</div>
{draftBills.map((bill) => (
  <div className="draft-bills-row draft-bills-table" key={bill.sale_id}>
    <span><strong>{bill.sale_number}</strong></span>
    <span>{new Date(bill.sale_date).toLocaleString()}</span>
    <span>{bill.sale_status}</span>
    <span>{formatMoney(Number(bill.total_amount), currency)}</span>
    <span>
      <button
        type="button"
        onClick={() => void openDraftBill(bill.sale_id)}
      >
        Open
      </button>
    </span>
  </div>
))}
      </div>
    )}
  </section>
)}
            {activeView === 'employees' &&
  authenticatedUser?.is_company_owner === true && (
              <section className="catalog-panel full-panel">
                <div className="panel-header">
                  <div>
                    <p className="eyebrow">Team management</p>
                    <h3>Employees</h3>
                    <p className="helper-text">
                      Invite employees and assign their roles and branches.
                    </p>
                  </div>
                </div>

                {employeesLoading && (
                  <p className="helper-text">
                    Loading company roles and branches...
                  </p>
                )}

                {employeeError && (
                  <p className="error-message" role="alert">
                    {employeeError}
                  </p>
                )}
<div className="info-card">
  <h4>Invite an employee</h4>

  <p className="helper-text">
    Enter the employee's details to begin the invitation process.
  </p>

  <div className="employee-invitation-form">
    <label>
      Full name
      <input
        type="text"
        value={employeeFullName}
        onChange={(event) => setEmployeeFullName(event.target.value)}
        placeholder="Employee full name"
      />
    </label>

    <label>
      Email address
      <input
        type="email"
        value={employeeEmail}
        onChange={(event) => setEmployeeEmail(event.target.value)}
        placeholder="employee@example.com"
      />
    </label>
  </div>

  <label className="employee-role-field">
    Employee role
  <select
    value={employeeRoleId ?? ''}
    onChange={(event) =>
      setEmployeeRoleId(
        event.target.value ? Number(event.target.value) : null,
      )
    }
  >
    <option value="">Select a role</option>

    {employeeRoles.map((role) => (
      <option key={role.role_id} value={role.role_id}>
        {role.role_name}
      </option>
    ))}
    </select>
  </label>

  <div className="employee-branch-selection">
    <p className="field-label">Assign branches</p>

  {employeeBranches.map((branch) => (
    <label key={branch.branch_id} className="employee-branch-option">
      <input
        type="checkbox"
        checked={employeeBranchIds.includes(branch.branch_id)}
        onChange={(event) => {
          setEmployeeBranchIds((current) =>
            event.target.checked
              ? [...current, branch.branch_id]
              : current.filter((id) => id !== branch.branch_id),
          )
        }}
      />
      {branch.branch_name}
    </label>
  ))}
</div>
{employeeMessage && (
  <p className="success-message" role="status">
    {employeeMessage}
  </p>
)}

{employeeError && (
  <p className="error-message" role="alert">
    {employeeError}
  </p>
)}
<button
  type="button"
  className="primary-button"
  onClick={sendEmployeeInvitation}
  disabled={employeeSaving || employeesLoading}
>
  {employeeSaving ? 'Sending invitation...' : 'Send invitation'}
</button>
 </div>
 <div className="info-card">
  <h4>Manage Company Roles</h4>
  {rolesLoading && (
  <p className="helper-text">Loading company roles and permissions...</p>
)}
<button
  type="button"
  className="primary-button"
  onClick={() => {
    setShowRoleForm((current) => !current)
    setRoleMessage('')
    setRoleError('')
  }}
>
  {showRoleForm ? 'Cancel' : 'Create New Role'}
</button>

{showRoleForm && (
  <div className="company-role-form">
    <label>
      Job title
      <input
        type="text"
        value={newRoleName}
        onChange={(event) => setNewRoleName(event.target.value)}
        placeholder="e.g. Senior Mechanic"
        maxLength={100}
      />
    </label>

    <label>
      Description
      <textarea
        value={newRoleDescription}
        onChange={(event) => setNewRoleDescription(event.target.value)}
        placeholder="Describe the responsibilities of this role."
        maxLength={255}
        rows={3}
      />
    </label>
    <div className="role-permission-selection">
  <h4>Assign Permissions</h4>

  <p className="helper-text">
    Select the permissions this role should have.
  </p>

{Object.entries(
  availablePermissions.reduce<Record<string, RolePermission[]>>(
    (groups, permission) => {
      if (!groups[permission.module]) {
        groups[permission.module] = []
      }

      groups[permission.module].push(permission)
      return groups
    },
    {},
  ),
).map(([module, permissions]) => (
  <div key={module} className="role-permission-group">
    <h5>{module}</h5>

    <div className="role-permission-options">
      {permissions.map((permission) => (
        <label
          key={permission.permission_id}
          className="role-permission-option"
        >
          <input
            type="checkbox"
            checked={selectedPermissionIds.includes(
              permission.permission_id,
            )}
            onChange={(event) => {
              setSelectedPermissionIds((current) =>
                event.target.checked
                  ? [...current, permission.permission_id]
                  : current.filter(
                      (id) => id !== permission.permission_id,
                    ),
              )
            }}
          />

          <span>{permission.permission_name}</span>
        </label>
      ))}
    </div>
  </div>
))}

</div>

{roleError && (
  <p className="error-message" role="alert">{roleError}</p>
)}


<button
  type="button"
  className="primary-button"
  onClick={saveCompanyRole}
  disabled={roleSaving}
>
  {roleSaving
  ? 'Saving...'
  : editingRoleId !== null
    ? 'Save Changes'
    : 'Save Role'}
</button>
  </div>
)}

{roleMessage && (
  <p className="success-message" role="status">{roleMessage}</p>
)}
  <p className="helper-text">
    View the job roles configured for your company.
  </p>

  <div className="company-role-list">
    {companyRoles.map((role) => (
      <div key={role.role_id} className="company-role-item">
        <div>
          <strong>{role.role_name}</strong>
          <p className="helper-text">
            {role.description || 'No description provided.'}
          </p>
        </div>
<div className="role-actions">
  <span className={role.is_active ? 'success-message' : 'helper-text'}>
    {role.is_active ? 'Active' : 'Inactive'}
  </span>
{role.is_active === 1 ? (
  <>
    <button
      type="button"
      className="secondary-button"
      onClick={() => startEditingCompanyRole(role)}
    >
      Edit
    </button>

    <button
      type="button"
      className="secondary-button"
      onClick={() => changeCompanyRoleStatus(role, 'deactivate')}
    >
      Deactivate
    </button>
  </>
) : (
  <button
    type="button"
    className="secondary-button"
    onClick={() => changeCompanyRoleStatus(role, 'reactivate')}
  >
    Reactivate
  </button>
)}
</div>
      </div>
    ))}

    {companyRoles.length === 0 && (
      <p className="helper-text">No company roles found.</p>
    )}
  </div>
</div>
              </section>
            )}
            {activeView === 'customers' && (
              <section className="info-card full-panel">
                <p className="eyebrow">Customer management</p>
                <h3>Customers</h3>
                <p>
                  This module is reserved for customer profiles, vehicle details,
                  contact information, and customer sales history.
                </p>
                <p className="helper-text">
                  No customer records are stored in this demo yet.
                </p>
              </section>
            )}

            {activeView === 'reports' && (
              <section className="info-card full-panel">
                <p className="eyebrow">Business intelligence</p>
                <h3>Reports</h3>
                <ul className="bullet-list">
                <li>Completed sales today: {formatMoney(salesToday, currency)}</li>
                  <li>Payments received today: {formatMoney(paymentsReceivedToday, currency)}</li>
                  <li>Products in catalogue: {tenantProducts.length}</li>
                  <li>Low-stock products: {lowStockCount}</li>
                  <li>Out-of-stock products: {outOfStockCount}</li>
                  <li>Inventory value at cost: {formatMoney(inventoryValue, currency)}</li>
                </ul>
                <p className="helper-text">
                
                  accounting records.
                </p>
              </section>
            )}

            {activeView === 'integrations' && authenticatedUser?.is_company_owner === true && (
              <section className="info-card full-panel">
                <p className="eyebrow">Company connections</p>
                <h3>Payment & tax integrations</h3>
                <p className="helper-text">Each company keeps its own credentials. Sandbox and production settings are separate. Do not paste live credentials into a sandbox configuration.</p>
                {integrationLoading && <p>Loading integration status...</p>}
                {integrationError && <p className="error-message" role="alert">{integrationError}</p>}
                {integrationMessage && <p className="success-message" role="status">{integrationMessage}</p>}

                <div className="product-form">
                  <h4>M-Pesa Daraja</h4>
                  <p className="helper-text">Configure PayBill or Till credentials. STK Push sends a prompt to the customer; C2B receives incoming PayBill/Till payments.</p>
                  <div className="product-form-grid">
                    <label>Environment
                      <select value={mpesaForm.environment} onChange={(e) => setMpesaForm((v) => ({ ...v, environment: e.target.value }))}>
                        <option value="SANDBOX">Sandbox</option><option value="PRODUCTION">Production</option>
                      </select>
                    </label>
                    <label>Shortcode / PayBill / Till<input value={mpesaForm.short_code} onChange={(e) => setMpesaForm((v) => ({ ...v, short_code: e.target.value }))} placeholder="Safaricom shortcode" /></label>
                    <label>Consumer key<input value={mpesaForm.consumer_key} onChange={(e) => setMpesaForm((v) => ({ ...v, consumer_key: e.target.value }))} placeholder="Daraja consumer key" /></label>
                    <label>Consumer secret<input type="password" value={mpesaForm.consumer_secret} onChange={(e) => setMpesaForm((v) => ({ ...v, consumer_secret: e.target.value }))} placeholder="Leave blank to keep saved value" /></label>
                    <label>Passkey<input type="password" value={mpesaForm.passkey} onChange={(e) => setMpesaForm((v) => ({ ...v, passkey: e.target.value }))} placeholder="STK passkey" /></label>
                    <label>Party B (Till / shortcode)<input value={mpesaForm.party_b} onChange={(e) => setMpesaForm((v) => ({ ...v, party_b: e.target.value }))} placeholder="Defaults to shortcode" /></label>
                    <label>Payment type
                      <select value={mpesaForm.transaction_type} onChange={(e) => setMpesaForm((v) => ({ ...v, transaction_type: e.target.value }))}>
                        <option value="CustomerPayBillOnline">PayBill</option><option value="CustomerBuyGoodsOnline">Buy Goods / Till</option>
                      </select>
                    </label>
                  </div>
                  <label className="integration-toggle"><input type="checkbox" checked={mpesaForm.enabled} onChange={(e) => setMpesaForm((v) => ({ ...v, enabled: e.target.checked }))} /> Enable M-Pesa for this company</label>
                  <div className="form-actions">
                    <button type="button" className="primary-button" onClick={saveMpesaIntegration} disabled={integrationSaving}>{integrationSaving ? 'Saving...' : 'Save M-Pesa settings'}</button>
                    <button type="button" className="secondary-button" onClick={() => runIntegrationAction('register-c2b')} disabled={integrationSaving || !integrationStatus?.mpesa?.enabled}>Register C2B URLs</button>
                  </div>
                  <p className="helper-text">Status: {integrationStatus?.mpesa?.connection_status || 'NOT_CONFIGURED'}. Public HTTPS callback URL and callback token must be configured in the backend environment.</p>
                </div>

                <div className="product-form">
                  <h4>KRA eTIMS OSCU</h4>
                  <p className="helper-text">Use the taxpayer's KRA PIN and KRA-approved OSCU device details. Product KRA item/unit/tax mappings are also required before invoices can be transmitted.</p>
                  <div className="product-form-grid">
                    <label>Environment
                      <select value={etimsForm.environment} onChange={(e) => setEtimsForm((v) => ({ ...v, environment: e.target.value }))}>
                        <option value="SANDBOX">Sandbox</option><option value="PRODUCTION">Production</option>
                      </select>
                    </label>
                    <label>KRA PIN<input value={etimsForm.kra_pin} onChange={(e) => setEtimsForm((v) => ({ ...v, kra_pin: e.target.value }))} placeholder="PXXXXXXXXX..." /></label>
                    <label>eTIMS branch ID<input value={etimsForm.branch_id} onChange={(e) => setEtimsForm((v) => ({ ...v, branch_id: e.target.value }))} placeholder="00" /></label>
                    <label>OSCU device serial number<input value={etimsForm.device_serial_number} onChange={(e) => setEtimsForm((v) => ({ ...v, device_serial_number: e.target.value }))} placeholder="KRA-approved device serial" /></label>
                    <label>Integrator token (if issued)<input type="password" value={etimsForm.integration_token} onChange={(e) => setEtimsForm((v) => ({ ...v, integration_token: e.target.value }))} placeholder="Optional KRA-issued token" /></label>
                  </div>
                  <label className="integration-toggle"><input type="checkbox" checked={etimsForm.enabled} onChange={(e) => setEtimsForm((v) => ({ ...v, enabled: e.target.checked }))} /> Enable eTIMS invoice submission</label>
                  <div className="form-actions">
                    <button type="button" className="primary-button" onClick={saveEtimsIntegration} disabled={integrationSaving}>{integrationSaving ? 'Saving...' : 'Save eTIMS settings'}</button>
                    <button type="button" className="secondary-button" onClick={() => runIntegrationAction('activate-etims')} disabled={integrationSaving || !integrationStatus?.etims?.enabled}>Activate OSCU device</button>
                  </div>
                  <p className="helper-text">Status: {integrationStatus?.etims?.connection_status || 'NOT_CONFIGURED'}. KRA production use requires the taxpayer's approved device and applicable integration certification.</p>
                </div>
              </section>
            )}
          </>
        )}

        {!companiesLoading && !selectedTenant && (
          <section className="info-card full-panel">
            <h3>Company information unavailable</h3>
            <p>
              {companiesError ||
                'No active companies were returned by the server.'}
            </p>
            <p className="helper-text">
              Check that the backend is running and that an active company is
              registered in MySQL.
            </p>
          </section>
        )}

        <footer className="app-footer">
          <span>Ochitech POS</span>
          <span>Multi-business POS · Live API connected</span>
        </footer>
      </main>
    </div>
)
}

export default App























