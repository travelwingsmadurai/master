// src/pages/BankManagement.js
import React, { useState, useEffect, useMemo } from 'react';
import {
  Box, Typography, Paper, Button, TextField, Table, TableBody,
  TableCell, TableContainer, TableHead, TableRow, Dialog, DialogTitle,
  DialogContent, DialogActions, IconButton, Tooltip, Alert,
  InputAdornment, CircularProgress, Grid, Avatar, Chip,
  FormControl, InputLabel, Select, MenuItem
} from '@mui/material';
import {
  Add, Edit, Delete, Search, AccountBalance, Visibility, VisibilityOff, Clear,
  ReceiptLong
} from '@mui/icons-material';
import { collection, getDocs, addDoc, updateDoc, deleteDoc, doc, query, where } from 'firebase/firestore';
import { db } from '../config/firebase';

const BankManagement = () => {
  const [banks, setBanks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState('');

  // Search state
  const [searchTerm, setSearchTerm] = useState('');

  // Dialog state
  const [openDialog, setOpenDialog] = useState(false);
  const [editingId, setEditingId] = useState(null);

  // Split Opening Balance into Credit and Debit
  const [formData, setFormData] = useState({
    bankName: '',
    accountNumber: '',
    openingCredit: '',
    openingDebit: ''
  });

  // Visibility state for masked accounts
  const [visibleAccounts, setVisibleAccounts] = useState({});

  // ─── Bank Statement State ───
  const [statementBankId, setStatementBankId] = useState('');
  const [statementTxns, setStatementTxns] = useState([]);
  const [statementLoading, setStatementLoading] = useState(false);

  // ─── NEW: Date Range Filter ───
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const banksCollectionRef = collection(db, 'banks');

  useEffect(() => {
    fetchBanks();
  }, []);

  const fetchBanks = async () => {
    setLoading(true);
    try {
      const snap = await getDocs(banksCollectionRef);
      const data = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      data.sort((a, b) => (a.bankName || '').localeCompare(b.bankName || ''));
      setBanks(data);
    } catch (err) {
      console.error("Error fetching banks:", err);
      setError('Failed to load bank list.');
    } finally {
      setLoading(false);
    }
  };

  const handleOpenDialog = (bank = null) => {
    setError(null);
    setSuccess('');
    if (bank) {
      setEditingId(bank.id);

      // Backwards compatibility for older banks that only had a single 'openingBalance'
      let creditVal = bank.openingCredit;
      let debitVal = bank.openingDebit;

      if (creditVal === undefined && debitVal === undefined) {
        if (bank.openingBalance > 0) creditVal = bank.openingBalance;
        if (bank.openingBalance < 0) debitVal = Math.abs(bank.openingBalance);
      }

      setFormData({
        bankName: bank.bankName,
        accountNumber: bank.accountNumber,
        openingCredit: creditVal ? String(creditVal) : '',
        openingDebit: debitVal ? String(debitVal) : ''
      });
    } else {
      setEditingId(null);
      setFormData({ bankName: '', accountNumber: '', openingCredit: '', openingDebit: '' });
    }
    setOpenDialog(true);
  };

  const handleCloseDialog = () => {
    setOpenDialog(false);
    setFormData({ bankName: '', accountNumber: '', openingCredit: '', openingDebit: '' });
    setEditingId(null);
  };

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setFormData(prev => ({ ...prev, [name]: value }));
  };

  const handleSave = async () => {
    const nameClean = formData.bankName.trim();
    const accClean = formData.accountNumber.trim();
    const opCredit = parseFloat(formData.openingCredit) || 0;
    const opDebit = parseFloat(formData.openingDebit) || 0;

    // Net opening balance = Credit - Debit
    const netOpening = opCredit - opDebit;

    if (!nameClean || !accClean) {
      setError('Both Bank Name and Account Number are required.');
      return;
    }

    const isDuplicate = banks.some(b =>
      (b.bankName.toLowerCase() === nameClean.toLowerCase() ||
        b.accountNumber === accClean) &&
      b.id !== editingId
    );

    if (isDuplicate) {
      setError('A bank with this Name or Account Number already exists.');
      return;
    }

    try {
      if (editingId) {
        await updateDoc(doc(db, 'banks', editingId), {
          bankName: nameClean,
          accountNumber: accClean,
          openingCredit: opCredit,
          openingDebit: opDebit,
          openingBalance: netOpening, // Kept for backwards compatibility
          updatedAt: new Date().toISOString()
        });
        setSuccess('Bank updated successfully.');
      } else {
        await addDoc(banksCollectionRef, {
          bankName: nameClean,
          accountNumber: accClean,
          openingCredit: opCredit,
          openingDebit: opDebit,
          openingBalance: netOpening, // Kept for backwards compatibility
          createdAt: new Date().toISOString()
        });
        setSuccess('Bank added successfully.');
      }
      handleCloseDialog();
      fetchBanks();

      // If the updated bank is currently selected in the statement, refresh it
      if (statementBankId === editingId) {
        handleStatementBankChange({ target: { value: editingId } });
      }
    } catch (err) {
      console.error("Error saving bank:", err);
      setError('Failed to save bank details.');
    }
  };

  const handleDelete = async (id, bankName) => {
    if (!window.confirm(`Are you sure you want to delete ${bankName}?`)) return;

    try {
      const q = query(collection(db, 'bankLedger'), where('bankId', '==', id));
      const snap = await getDocs(q);

      const qName = query(collection(db, 'bankLedger'), where('bankName', '==', bankName));
      const snapName = await getDocs(qName);

      if (!snap.empty || !snapName.empty) {
        setError(`Cannot delete: This bank is linked to existing transactions in the ledger.`);
        setSuccess('');
        return;
      }

      await deleteDoc(doc(db, 'banks', id));
      setSuccess('Bank deleted successfully.');
      setError(null);
      fetchBanks();

      if (statementBankId === id) {
        setStatementBankId('');
        setStatementTxns([]);
      }
    } catch (err) {
      console.error("Error deleting bank:", err);
      setError('Failed to delete bank. Ensure you have permission.');
    }
  };

  const toggleVisibility = (id) => {
    setVisibleAccounts(prev => ({ ...prev, [id]: !prev[id] }));
  };

  const maskAccount = (acc) => {
    if (!acc) return '';
    const str = String(acc);
    if (str.length <= 4) return str;
    return '•'.repeat(str.length - 4) + str.slice(-4);
  };

  const filteredBanks = banks.filter(b => {
    const term = searchTerm.toLowerCase();
    return b.bankName?.toLowerCase().includes(term) || b.accountNumber?.includes(term);
  });

  // ─── Fetch Bank Statement Details ───
  const handleStatementBankChange = async (e) => {
    const bankId = e.target.value;
    setStatementBankId(bankId);

    if (!bankId) {
      setStatementTxns([]);
      return;
    }

    setStatementLoading(true);
    try {
      const selectedBank = banks.find(b => b.id === bankId);

      // Fetch Credits (Receipts)
      const qReceipts = query(collection(db, 'receipts'), where('bankId', '==', bankId));
      const receiptsSnap = await getDocs(qReceipts);
      const receipts = receiptsSnap.docs.map(d => {
        const x = d.data();
        return {
          id: d.id,
          date: x.date,
          party: x.customerName || 'Customer',
          type: 'Receipt (Credit)',
          credit: Number(x.amount) || 0,
          debit: 0,
          ref: x.receiptNo
        };
      });

      // Fetch Debits (Supplier Payments)
      const qVouchers = query(collection(db, 'supplierPaymentVouchers'), where('bankId', '==', bankId));
      const vouchersSnap = await getDocs(qVouchers);
      const vouchers = vouchersSnap.docs.map(d => {
        const x = d.data();
        return {
          id: d.id,
          date: x.date,
          party: x.supplierName || 'Supplier',
          type: 'Payment (Debit)',
          credit: 0,
          debit: Number(x.amount) || 0,
          ref: x.voucherNo
        };
      });

      // Combine, Sort by Date, and Calculate Running Balance starting from Net Opening Balance
      const combined = [...receipts, ...vouchers].sort((a, b) => new Date(a.date) - new Date(b.date));

      // Fallback in case older bank doesn't have Credit/Debit fields
      const initialOpBal = (Number(selectedBank?.openingCredit) || 0) - (Number(selectedBank?.openingDebit) || 0) || Number(selectedBank?.openingBalance) || 0;

      let currentBalance = initialOpBal;
      const withBalances = combined.map(txn => {
        currentBalance += (txn.credit - txn.debit);
        return { ...txn, balance: currentBalance };
      });

      setStatementTxns(withBalances);
    } catch (err) {
      console.error("Error fetching bank statement:", err);
      setError('Failed to load statement for this bank.');
    } finally {
      setStatementLoading(false);
    }
  };

  // ─── Selected bank & raw opening values ───
  const selectedBankObj = banks.find(b => b.id === statementBankId);
  const currentOpeningCredit = Number(selectedBankObj?.openingCredit) || 0;
  const currentOpeningDebit = Number(selectedBankObj?.openingDebit) || 0;
  const currentNetOpening = currentOpeningCredit - currentOpeningDebit;

  // ─── NEW: Filtered statement + brought-forward + totals ───
  const {
    displayTxns,
    broughtForward,
    isStartFiltered,
    totalCredit,
    totalDebit,
    closingBalance
  } = useMemo(() => {
    const hasFilter = Boolean(startDate || endDate);

    let filtered = statementTxns;
    if (hasFilter) {
      const start = startDate ? new Date(startDate) : null;
      const end = endDate ? new Date(`${endDate}T23:59:59.999`) : null;

      filtered = statementTxns.filter(t => {
        const d = new Date(t.date);
        if (start && d < start) return false;
        if (end && d > end) return false;
        return true;
      });
    }

    // Balance carried forward to start of the filtered range
    let bf = currentNetOpening;
    if (startDate) {
      const start = new Date(startDate);
      const before = statementTxns.filter(t => new Date(t.date) < start);
      bf = currentNetOpening + before.reduce((s, t) => s + t.credit - t.debit, 0);
    }

    const tc = filtered.reduce((s, t) => s + t.credit, 0);
    const td = filtered.reduce((s, t) => s + t.debit, 0);
    const cb = bf + tc - td;

    return {
      displayTxns: filtered,
      broughtForward: bf,
      isStartFiltered: Boolean(startDate),
      totalCredit: tc,
      totalDebit: td,
      closingBalance: cb
    };
  }, [statementTxns, startDate, endDate, currentNetOpening]);

  const clearDateFilters = () => {
    setStartDate('');
    setEndDate('');
  };

  const inputStyle = {
    '& .MuiOutlinedInput-root': {
      borderRadius: 2, backgroundColor: '#fff',
      '& fieldset': { borderColor: '#e0e0e0' },
      '&:hover fieldset': { borderColor: '#1976d2' }
    }
  };

  return (
    <Box sx={{ maxWidth: 1200, mx: 'auto', pb: 4 }}>

      {/* Header Banner */}
      <Box sx={{
        position: 'relative', borderRadius: 3, overflow: 'hidden', mb: 4, px: 4, py: 2.5,
        minHeight: 120, background: 'linear-gradient(90deg, #e3f2fd 0%, #bbdefb 100%)',
        display: 'flex', alignItems: 'center'
      }}>
        <Box sx={{ zIndex: 1 }}>
          <Typography variant="h4" fontWeight="800" color="#0d47a1" gutterBottom>
            Bank Management
          </Typography>
          <Typography variant="subtitle1" color="#424242" fontWeight="500">
            Manage accounts and view detailed bank statements.
          </Typography>
        </Box>
      </Box>

      {error && <Alert severity="error" sx={{ mb: 3 }} onClose={() => setError(null)}>{error}</Alert>}
      {success && <Alert severity="success" sx={{ mb: 3 }} onClose={() => setSuccess('')}>{success}</Alert>}

      <Paper elevation={0} sx={{ p: 4, borderRadius: 3, border: '1px solid #e0e0e0' }}>

        {/* Toolbar */}
        <Box display="flex" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={2} mb={3}>
          <Box display="flex" alignItems="center" gap={2}>
            <Avatar sx={{ bgcolor: '#1976d2', width: 54, height: 54 }}>
              <AccountBalance fontSize="large" />
            </Avatar>
            <Box>
              <Typography variant="h5" fontWeight="bold">Registered Banks</Typography>
              <Typography variant="body2" color="text.secondary">{banks.length} account(s) registered</Typography>
            </Box>
          </Box>

          <Box display="flex" gap={2} alignItems="center" flexWrap="wrap">
            <TextField
              size="small"
              placeholder="Search by bank name or account..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              sx={{ minWidth: 280, ...inputStyle }}
              InputProps={{
                startAdornment: <InputAdornment position="start"><Search /></InputAdornment>,
                endAdornment: searchTerm && (
                  <InputAdornment position="end">
                    <IconButton size="small" onClick={() => setSearchTerm('')}><Clear fontSize="small" /></IconButton>
                  </InputAdornment>
                )
              }}
            />
            <Button
              variant="contained"
              startIcon={<Add />}
              onClick={() => handleOpenDialog()}
              sx={{ height: 40, bgcolor: '#1976d2', '&:hover': { bgcolor: '#1565c0' } }}
            >
              Add New Bank
            </Button>
          </Box>
        </Box>

        {/* Bank List Table */}
        {loading ? (
          <Box display="flex" justifyContent="center" py={5}><CircularProgress /></Box>
        ) : (
          <TableContainer>
            <Table>
              <TableHead sx={{ bgcolor: '#f5f7fa' }}>
                <TableRow>
                  <TableCell sx={{ fontWeight: 'bold' }}>Bank Name</TableCell>
                  <TableCell sx={{ fontWeight: 'bold' }}>Account Number</TableCell>
                  <TableCell sx={{ fontWeight: 'bold' }}>Net Opening Balance (₹)</TableCell>
                  <TableCell sx={{ fontWeight: 'bold', width: '150px' }}>Actions</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {filteredBanks.length > 0 ? (
                  filteredBanks.map((bank) => {
                    // Fallback for older banks
                    const net = bank.openingCredit !== undefined
                      ? (Number(bank.openingCredit) - Number(bank.openingDebit))
                      : Number(bank.openingBalance);

                    return (
                      <TableRow key={bank.id} hover>
                        <TableCell>
                          <Typography fontWeight="600" color="primary.main">{bank.bankName}</Typography>
                        </TableCell>
                        <TableCell>
                          <Box display="flex" alignItems="center" gap={1}>
                            <Typography sx={{ fontFamily: 'monospace', fontSize: '1rem' }}>
                              {visibleAccounts[bank.id] ? bank.accountNumber : maskAccount(bank.accountNumber)}
                            </Typography>
                            <IconButton size="small" onClick={() => toggleVisibility(bank.id)}>
                              {visibleAccounts[bank.id] ? <VisibilityOff fontSize="small" /> : <Visibility fontSize="small" />}
                            </IconButton>
                          </Box>
                        </TableCell>
                        <TableCell>
                          <Typography fontWeight="500" color={net < 0 ? "error.main" : "text.primary"}>
                            {Number(net || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                          </Typography>
                        </TableCell>
                        <TableCell>
                          <Tooltip title="Edit Bank">
                            <IconButton color="primary" size="small" onClick={() => handleOpenDialog(bank)}>
                              <Edit fontSize="small" />
                            </IconButton>
                          </Tooltip>
                          <Tooltip title="Delete Bank">
                            <IconButton color="error" size="small" onClick={() => handleDelete(bank.id, bank.bankName)}>
                              <Delete fontSize="small" />
                            </IconButton>
                          </Tooltip>
                        </TableCell>
                      </TableRow>
                    );
                  })
                ) : (
                  <TableRow>
                    <TableCell colSpan={4} align="center" sx={{ py: 5 }}>
                      <Typography color="text.secondary">No banks found matching your search.</Typography>
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </Paper>

      {/* ─── BANK STATEMENT SECTION (At the end) ─── */}
      <Paper elevation={0} sx={{ p: 4, mt: 4, borderRadius: 3, border: '1px solid #1976d2', bgcolor: '#f8fbff' }}>
        <Box display="flex" alignItems="center" gap={2} mb={3}>
          <Avatar sx={{ bgcolor: '#2e7d32', width: 54, height: 54 }}>
            <ReceiptLong fontSize="large" />
          </Avatar>
          <Box>
            <Typography variant="h5" fontWeight="bold" color="#1b5e20">Bank Statement</Typography>
            <Typography variant="body2" color="text.secondary">
              Select a bank account below to view all its transactions and running balance.
            </Typography>
          </Box>
        </Box>

        {/* Bank selector + Date range filter */}
        <Box display="flex" gap={2} mb={2} flexWrap="wrap" alignItems="center">
          <FormControl sx={{ flex: '1 1 300px', maxWidth: 400, ...inputStyle }}>
            <InputLabel>Choose Bank Account</InputLabel>
            <Select
              value={statementBankId}
              onChange={handleStatementBankChange}
              label="Choose Bank Account"
            >
              <MenuItem value=""><em>-- Select a bank --</em></MenuItem>
              {banks.map(b => (
                <MenuItem key={b.id} value={b.id}>
                  {b.bankName} (••••{String(b.accountNumber).slice(-4)})
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          {/* ─── NEW: Start Date ─── */}
          <TextField
            type="date"
            label="Start Date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            sx={{ flex: '0 0 200px', ...inputStyle }}
            InputLabelProps={{ shrink: true }}
            disabled={!statementBankId}
          />

          {/* ─── NEW: End Date ─── */}
          <TextField
            type="date"
            label="End Date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            sx={{ flex: '0 0 200px', ...inputStyle }}
            InputLabelProps={{ shrink: true }}
            disabled={!statementBankId}
          />

          {(startDate || endDate) && (
            <Chip
              label={`Filtered: ${startDate || 'Beginning'} → ${endDate || 'Today'}`}
              onDelete={clearDateFilters}
              color="primary"
              variant="outlined"
              size="small"
            />
          )}
        </Box>

        {statementLoading ? (
          <Box display="flex" justifyContent="center" py={5}><CircularProgress /></Box>
        ) : statementBankId ? (
          <TableContainer component={Paper} variant="outlined" sx={{ bgcolor: '#fff' }}>
            <Table>
              <TableHead sx={{ bgcolor: '#e8f5e9' }}>
                <TableRow>
                  <TableCell sx={{ fontWeight: 'bold' }}>Date</TableCell>
                  <TableCell sx={{ fontWeight: 'bold' }}>Customer / Party</TableCell>
                  <TableCell sx={{ fontWeight: 'bold' }}>Transaction Type</TableCell>
                  <TableCell align="right" sx={{ fontWeight: 'bold' }}>Credit (In) ₹</TableCell>
                  <TableCell align="right" sx={{ fontWeight: 'bold' }}>Debit (Out) ₹</TableCell>
                  <TableCell align="right" sx={{ fontWeight: 'bold', bgcolor: '#c8e6c9' }}>Balance ₹</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {/* Opening / Brought-forward Balance Row */}
                <TableRow sx={{ bgcolor: '#f9fbe7' }}>
                  <TableCell colSpan={3} align="right" sx={{ fontWeight: 'bold' }}>
                    {isStartFiltered ? `Balance Brought Forward (as of ${startDate}):` : 'Opening Balance:'}
                  </TableCell>
                  <TableCell align="right" sx={{ fontWeight: 'bold', color: !isStartFiltered && currentOpeningCredit > 0 ? 'success.main' : 'text.secondary' }}>
                    {!isStartFiltered && currentOpeningCredit > 0 ? currentOpeningCredit.toFixed(2) : '-'}
                  </TableCell>
                  <TableCell align="right" sx={{ fontWeight: 'bold', color: !isStartFiltered && currentOpeningDebit > 0 ? 'error.main' : 'text.secondary' }}>
                    {!isStartFiltered && currentOpeningDebit > 0 ? currentOpeningDebit.toFixed(2) : '-'}
                  </TableCell>
                  <TableCell align="right" sx={{ fontWeight: 'bold', color: broughtForward < 0 ? 'error.main' : 'text.primary' }}>
                    {broughtForward.toFixed(2)}
                  </TableCell>
                </TableRow>

                {displayTxns.length > 0 ? (
                  displayTxns.map((txn) => (
                    <TableRow key={txn.id} hover>
                      <TableCell>{txn.date}</TableCell>
                      <TableCell>
                        <Typography fontWeight="500">{txn.party}</Typography>
                        {txn.ref && <Typography variant="caption" color="text.secondary">Ref: {txn.ref}</Typography>}
                      </TableCell>
                      <TableCell>
                        <Chip
                          size="small"
                          label={txn.type}
                          color={txn.credit > 0 ? "success" : "warning"}
                          variant="outlined"
                        />
                      </TableCell>
                      <TableCell align="right" sx={{ color: 'success.main', fontWeight: txn.credit > 0 ? 'bold' : 'normal' }}>
                        {txn.credit > 0 ? txn.credit.toFixed(2) : '-'}
                      </TableCell>
                      <TableCell align="right" sx={{ color: 'error.main', fontWeight: txn.debit > 0 ? 'bold' : 'normal' }}>
                        {txn.debit > 0 ? txn.debit.toFixed(2) : '-'}
                      </TableCell>
                      <TableCell align="right" sx={{ fontWeight: 'bold', bgcolor: '#f1f8e9' }}>
                        {txn.balance.toFixed(2)}
                      </TableCell>
                    </TableRow>
                  ))
                ) : (
                  <TableRow>
                    <TableCell colSpan={6} align="center" sx={{ py: 4 }}>
                      {(startDate || endDate)
                        ? 'No transactions found in the selected date range.'
                        : 'No transactions found for this bank account.'}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
              {/* ─── TOTALS FOOTER (reflects filtered range) ─── */}
              <TableBody>
                <TableRow sx={{ bgcolor: '#e3f2fd' }}>
                  <TableCell colSpan={3} align="right" sx={{ fontWeight: 'bold', fontSize: '1rem' }}>
                    {(startDate || endDate) ? 'Totals for Selected Period:' : 'Overall Totals:'}
                  </TableCell>
                  <TableCell align="right" sx={{ fontWeight: 'bold', color: 'success.main', fontSize: '1.1rem' }}>
                    ₹{totalCredit.toFixed(2)}
                  </TableCell>
                  <TableCell align="right" sx={{ fontWeight: 'bold', color: 'error.main', fontSize: '1.1rem' }}>
                    ₹{totalDebit.toFixed(2)}
                  </TableCell>
                  <TableCell align="right" sx={{ fontWeight: 'bold', color: 'primary.main', fontSize: '1.1rem', bgcolor: '#bbdefb' }}>
                    ₹{closingBalance.toFixed(2)}
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </TableContainer>
        ) : null}
      </Paper>

      {/* Add / Edit Dialog */}
      <Dialog open={openDialog} onClose={handleCloseDialog} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ fontWeight: 'bold' }}>
          {editingId ? 'Edit Bank Details' : 'Add New Bank'}
        </DialogTitle>
        <DialogContent dividers>
          <Grid container spacing={3} sx={{ mt: 0.5 }}>
            <Grid size={{ xs: 12 }}>
              <TextField
                fullWidth
                label="Bank Name *"
                name="bankName"
                value={formData.bankName}
                onChange={handleInputChange}
                placeholder="e.g. SBI Bank, HDFC Bank"
                sx={inputStyle}
                autoFocus
              />
            </Grid>
            <Grid size={{ xs: 12 }}>
              <TextField
                fullWidth
                label="Account Number *"
                name="accountNumber"
                value={formData.accountNumber}
                onChange={handleInputChange}
                placeholder="Enter full account number"
                sx={inputStyle}
              />
            </Grid>

            {/* Split Opening Balance */}
            <Grid size={{ xs: 6 }}>
              <TextField
                fullWidth
                type="number"
                label="Opening Credit (₹)"
                name="openingCredit"
                value={formData.openingCredit}
                onChange={handleInputChange}
                placeholder="0.00"
                helperText="Positive balance"
                sx={inputStyle}
                inputProps={{ step: '0.01', min: '0' }}
              />
            </Grid>
            <Grid size={{ xs: 6 }}>
              <TextField
                fullWidth
                type="number"
                label="Opening Debit (₹)"
                name="openingDebit"
                value={formData.openingDebit}
                onChange={handleInputChange}
                placeholder="0.00"
                helperText="Overdraft / negative balance"
                sx={inputStyle}
                inputProps={{ step: '0.01', min: '0' }}
              />
            </Grid>
          </Grid>
        </DialogContent>
        <DialogActions sx={{ p: 2 }}>
          <Button onClick={handleCloseDialog} color="inherit">Cancel</Button>
          <Button onClick={handleSave} variant="contained" sx={{ bgcolor: '#1976d2' }}>
            {editingId ? 'Update Bank' : 'Save Bank'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default BankManagement;