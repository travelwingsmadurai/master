// src/pages/BankManagement.js
import React, { useState, useEffect } from 'react';
import {
  Box, Typography, Paper, Button, TextField, Table, TableBody,
  TableCell, TableContainer, TableHead, TableRow, Dialog, DialogTitle,
  DialogContent, DialogActions, IconButton, Tooltip, Alert,
  InputAdornment, CircularProgress, Grid, Avatar, Chip
} from '@mui/material';
import {
  Add, Edit, Delete, Search, AccountBalance, Visibility, VisibilityOff, Clear,
  ReceiptLong, Close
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
  const [formData, setFormData] = useState({ bankName: '', accountNumber: '' });
  
  // Visibility state for masked accounts
  const [visibleAccounts, setVisibleAccounts] = useState({});

  // ─── Ledger View State ───
  const [selectedBank, setSelectedBank] = useState(null);
  const [ledgerTxns, setLedgerTxns] = useState([]);
  const [ledgerLoading, setLedgerLoading] = useState(false);

  const banksCollectionRef = collection(db, 'banks');

  useEffect(() => {
    fetchBanks();
  }, []);

  const fetchBanks = async () => {
    setLoading(true);
    try {
      const snap = await getDocs(banksCollectionRef);
      const data = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      // Sort alphabetically by bank name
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
      setFormData({ bankName: bank.bankName, accountNumber: bank.accountNumber });
    } else {
      setEditingId(null);
      setFormData({ bankName: '', accountNumber: '' });
    }
    setOpenDialog(true);
  };

  const handleCloseDialog = () => {
    setOpenDialog(false);
    setFormData({ bankName: '', accountNumber: '' });
    setEditingId(null);
  };

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setFormData(prev => ({ ...prev, [name]: value }));
  };

  const handleSave = async () => {
    const nameClean = formData.bankName.trim();
    const accClean = formData.accountNumber.trim();

    if (!nameClean || !accClean) {
      setError('Both Bank Name and Account Number are required.');
      return;
    }

    // Duplicate check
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
        // Update
        await updateDoc(doc(db, 'banks', editingId), {
          bankName: nameClean,
          accountNumber: accClean,
          updatedAt: new Date().toISOString()
        });
        setSuccess('Bank updated successfully.');
      } else {
        // Add
        await addDoc(banksCollectionRef, {
          bankName: nameClean,
          accountNumber: accClean,
          createdAt: new Date().toISOString()
        });
        setSuccess('Bank added successfully.');
      }
      handleCloseDialog();
      fetchBanks();
    } catch (err) {
      console.error("Error saving bank:", err);
      setError('Failed to save bank details.');
    }
  };

  const handleDelete = async (id, bankName) => {
    if (!window.confirm(`Are you sure you want to delete ${bankName}?`)) return;

    try {
      // Check if bank is linked to any transactions in bankLedger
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
    } catch (err) {
      console.error("Error deleting bank:", err);
      setError('Failed to delete bank. Ensure you have permission.');
    }
  };

  const toggleVisibility = (id) => {
    setVisibleAccounts(prev => ({ ...prev, [id]: !prev[id] }));
  };

  // Mask account number: Show only last 4 digits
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

  // ─── Fetch and View Bank Ledger ───
  const handleViewLedger = async (bank) => {
    if (selectedBank?.id === bank.id) {
      setSelectedBank(null); // Toggle off if clicked again
      return;
    }
    
    setSelectedBank(bank);
    setLedgerLoading(true);
    try {
      // Fetch Receipts (Credits)
      const qReceipts = query(collection(db, 'receipts'), where('bankId', '==', bank.id));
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

      // Fetch Supplier Payments (Debits)
      const qVouchers = query(collection(db, 'supplierPaymentVouchers'), where('bankId', '==', bank.id));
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

      // Combine and sort by date (ascending)
      const combined = [...receipts, ...vouchers].sort((a, b) => new Date(a.date) - new Date(b.date));
      setLedgerTxns(combined);
    } catch (err) {
      console.error("Error fetching ledger:", err);
      setError('Failed to load transactions for this bank.');
    } finally {
      setLedgerLoading(false);
    }
  };

  // Calculate Totals for the selected ledger
  const totalCredit = ledgerTxns.reduce((sum, t) => sum + t.credit, 0);
  const totalDebit = ledgerTxns.reduce((sum, t) => sum + t.debit, 0);
  const netTally = totalCredit - totalDebit;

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
            Manage your agency's bank accounts for seamless receipts and payments.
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
                  <TableCell sx={{ fontWeight: 'bold', width: '180px' }}>Actions</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {filteredBanks.length > 0 ? (
                  filteredBanks.map((bank) => (
                    <TableRow 
                      key={bank.id} 
                      hover 
                      selected={selectedBank?.id === bank.id}
                      sx={{ '&.Mui-selected': { bgcolor: '#e3f2fd' } }}
                    >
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
                        <Tooltip title="View Ledger">
                          <IconButton 
                            color={selectedBank?.id === bank.id ? "success" : "info"} 
                            size="small" 
                            onClick={() => handleViewLedger(bank)}
                          >
                            <ReceiptLong fontSize="small" />
                          </IconButton>
                        </Tooltip>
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
                  ))
                ) : (
                  <TableRow>
                    <TableCell colSpan={3} align="center" sx={{ py: 5 }}>
                      <Typography color="text.secondary">No banks found matching your search.</Typography>
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </Paper>

      {/* ─── SELECTED BANK LEDGER VIEW ─── */}
      {selectedBank && (
        <Paper elevation={0} sx={{ p: 4, mt: 4, borderRadius: 3, border: '1px solid #1976d2', bgcolor: '#f8fbff' }}>
          <Box display="flex" justifyContent="space-between" alignItems="center" mb={3}>
            <Box>
              <Typography variant="h5" fontWeight="bold" color="primary.main">
                Ledger for {selectedBank.bankName}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                Account: {maskAccount(selectedBank.accountNumber)}
              </Typography>
            </Box>
            <IconButton onClick={() => setSelectedBank(null)} color="error">
              <Close />
            </IconButton>
          </Box>

          {ledgerLoading ? (
            <Box display="flex" justifyContent="center" py={5}><CircularProgress /></Box>
          ) : ledgerTxns.length > 0 ? (
            <>
              <TableContainer component={Paper} variant="outlined" sx={{ bgcolor: '#fff' }}>
                <Table size="small">
                  <TableHead sx={{ bgcolor: '#e3f2fd' }}>
                    <TableRow>
                      <TableCell sx={{ fontWeight: 'bold' }}>Date</TableCell>
                      <TableCell sx={{ fontWeight: 'bold' }}>Customer / Party</TableCell>
                      <TableCell sx={{ fontWeight: 'bold' }}>Transaction Type</TableCell>
                      <TableCell align="right" sx={{ fontWeight: 'bold' }}>Credit (In) ₹</TableCell>
                      <TableCell align="right" sx={{ fontWeight: 'bold' }}>Debit (Out) ₹</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {ledgerTxns.map((txn) => (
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
                      </TableRow>
                    ))}
                  </TableBody>
                  {/* ─── TALLY FOOTER ─── */}
                  <TableBody>
                    <TableRow sx={{ bgcolor: '#f1f8e9' }}>
                      <TableCell colSpan={3} align="right" sx={{ fontWeight: 'bold' }}>Total Amounts:</TableCell>
                      <TableCell align="right" sx={{ fontWeight: 'bold', color: 'success.main' }}>
                        ₹{totalCredit.toFixed(2)}
                      </TableCell>
                      <TableCell align="right" sx={{ fontWeight: 'bold', color: 'error.main' }}>
                        ₹{totalDebit.toFixed(2)}
                      </TableCell>
                    </TableRow>
                    <TableRow sx={{ bgcolor: '#fff3e0' }}>
                      <TableCell colSpan={3} align="right" sx={{ fontWeight: 'bold', fontSize: '1rem' }}>
                        Net Tally (Credit - Debit):
                      </TableCell>
                      <TableCell colSpan={2} align="center" sx={{ fontWeight: 'bold', fontSize: '1.1rem', color: netTally >= 0 ? 'success.main' : 'error.main' }}>
                        ₹{netTally.toFixed(2)}
                      </TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </TableContainer>
            </>
          ) : (
            <Alert severity="info">No transactions found for this bank account.</Alert>
          )}
        </Paper>
      )}

      {/* Add / Edit Dialog */}
      <Dialog open={openDialog} onClose={handleCloseDialog} maxWidth="xs" fullWidth>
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