import React, { useState, useEffect, useCallback } from 'react';
import { collection, getDocs } from 'firebase/firestore';
import { db } from '../config/firebase';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { format } from 'date-fns';
import {
  Box, Button, Typography, Table, TableBody, TableCell, TableContainer,
  TableHead, TableRow, Paper, CircularProgress, Alert, TextField,
  Autocomplete, Grid, Avatar, Divider,
} from '@mui/material';
import { PictureAsPdf, FilterAlt, Lock } from '@mui/icons-material';

/* ---------- helpers ---------- */
const norm = (s) => String(s ?? '').trim().toLowerCase();

const safeDate = (v) => {
  if (!v) return '';
  try {
    if (typeof v === 'object' && typeof v.toDate === 'function') {
      return format(v.toDate(), 'yyyy-MM-dd');
    }
    if (v instanceof Date) return format(v, 'yyyy-MM-dd');
    if (typeof v === 'string') {
      const s = v.trim();
      let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
      if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
      m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
      if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
      const d = new Date(s);
      if (!Number.isNaN(d.getTime())) return format(d, 'yyyy-MM-dd');
      return s.substring(0, 10);
    }
    return format(new Date(v), 'yyyy-MM-dd');
  } catch {
    return '';
  }
};

const money = (v) =>
  (Number(v) || 0).toLocaleString('en-IN', {
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  });

const supplierLabel = (o) =>
  o?.name || o?.supplierName || o?.companyName || o?.id || '';

const ProfitLedger = () => {
  const [authenticated, setAuthenticated] = useState(false);
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState('');

  const [invoices, setInvoices] = useState([]);
  const [vouchers, setVouchers] = useState([]);
  const [suppliers, setSuppliers] = useState([]);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [isExporting, setIsExporting] = useState(false);

  const [selectedSupplier, setSelectedSupplier] = useState(null);
  const [supplierSearch, setSupplierSearch] = useState('');

  const [dateRange, setDateRange] = useState({
    startDate: format(new Date(new Date().setMonth(new Date().getMonth() - 1)), 'yyyy-MM-dd'),
    endDate: format(new Date(), 'yyyy-MM-dd'),
  });

  const handleLogin = (e) => {
    e.preventDefault();
    if (password === 'Mani1499') {
      setAuthenticated(true);
      setPassword('');
      setAuthError('');
    } else {
      setAuthError('Incorrect password. Please try again.');
    }
  };

  /* ---------- fetch ---------- */
  const fetchData = useCallback(async () => {
    if (!authenticated) return;
    setLoading(true);
    setError(null);

    try {
      const [invoiceSnap, voucherSnap, supplierSnap] = await Promise.all([
        getDocs(collection(db, 'invoices')),
        getDocs(collection(db, 'supplierPaymentVouchers')),
        getDocs(collection(db, 'suppliers')),
      ]);

      const invoiceData = invoiceSnap.docs.map((d) => {
        const x = d.data();
        const amount = Number(x.totalAmount ?? x.ticketPrice) || 0;
        const supplierAmount = Number(x.airlinePayable) || 0;
        return {
          id: d.id,
          invoiceNumber: x.invoiceNumber || 'N/A',
          customerName: x.customerName || '',
          ticketType: x.ticketType || '',
          date: safeDate(x.date || x.createdAt),
          supplierId: x.supplierId || '',
          supplierName: x.airlineName || x.supplierName || '',
          amount,
          supplierAmount,
          profit: amount - supplierAmount,
        };
      });

      const voucherData = voucherSnap.docs.map((d) => {
        const x = d.data();
        return {
          id: d.id,
          supplierId: x.supplierId || '',
          supplierName: x.supplierName || x.airlineName || '',
          voucherNo: x.voucherNo || 'N/A',
          date: safeDate(x.date),
          amount: Number(x.amount) || 0,
          paymentMethod: x.paymentMethod || '',
        };
      });

      const supplierData = supplierSnap.docs.map((d) => {
        const data = d.data();
        return {
          ...data,
          id: d.id,
          legacyId: data.id && data.id !== d.id ? data.id : null,
        };
      });

      setInvoices(invoiceData);
      setVouchers(voucherData);
      setSuppliers(supplierData);
    } catch (err) {
      console.error('Profit ledger error:', err);
      setError('Unable to load ledger. Check Firestore database permissions.');
    } finally {
      setLoading(false);
    }
  }, [authenticated]);

  useEffect(() => {
    if (authenticated) fetchData();
  }, [authenticated, fetchData]);

  /* ---------- supplier match ---------- */
  const matchesSupplier = (item) => {
    if (!selectedSupplier) return true;
    const selIds = [selectedSupplier.id, selectedSupplier.legacyId].filter(Boolean).map(String);
    const itemId = String(item.supplierId || '');
    if (itemId && selIds.includes(itemId)) return true;
    const selName = norm(supplierLabel(selectedSupplier));
    const itemName = norm(item.supplierName);
    return !!selName && itemName === selName;
  };

  /* ---------- filtered lists ---------- */
  const filteredInvoices = invoices.filter(
    (entry) => !!entry.date && entry.date >= dateRange.startDate && entry.date <= dateRange.endDate && matchesSupplier(entry)
  );

  const filteredVouchers = vouchers.filter(
    (voucher) => !!voucher.date && voucher.date >= dateRange.startDate && voucher.date <= dateRange.endDate && matchesSupplier(voucher)
  );

  /* ---------- group vouchers ---------- */
  const voucherGroups = {};
  filteredVouchers.forEach((voucher) => {
    const keys = new Set();
    if (voucher.supplierId) keys.add(`id:${String(voucher.supplierId)}`);
    if (voucher.supplierName) keys.add(`name:${norm(voucher.supplierName)}`);
    if (!keys.size) keys.add('unknown');
    keys.forEach((k) => { (voucherGroups[k] ||= []).push(voucher); });
  });

  const getVouchersForInvoice = (invoice) => {
    const out = [];
    const seen = new Set();
    const keys = [];
    if (invoice.supplierId) keys.push(`id:${String(invoice.supplierId)}`);
    if (invoice.supplierName) keys.push(`name:${norm(invoice.supplierName)}`);
    keys.forEach((k) => {
      (voucherGroups[k] || []).forEach((v) => {
        if (!seen.has(v.id)) { seen.add(v.id); out.push(v); }
      });
    });
    return out;
  };

  /* ---------- totals ---------- */
  const totalAmount = filteredInvoices.reduce((s, x) => s + x.amount, 0);
  const totalSupplierAmount = filteredInvoices.reduce((s, x) => s + x.supplierAmount, 0);
  const totalVoucherAmount = filteredVouchers.reduce((s, x) => s + x.amount, 0);
  const totalProfit = filteredInvoices.reduce((s, x) => s + x.profit, 0);
  const voucherDifference = totalVoucherAmount - totalSupplierAmount;

  /* ---------- actions ---------- */
  const applyFilters = () => {
    if (!dateRange.startDate || !dateRange.endDate || dateRange.startDate > dateRange.endDate) {
      setError('Please select a valid date range.');
      return;
    }
    setError(null);
  };

  const resetFilters = () => {
    setSelectedSupplier(null);
    setSupplierSearch('');
    setDateRange({
      startDate: format(new Date(new Date().setMonth(new Date().getMonth() - 1)), 'yyyy-MM-dd'),
      endDate: format(new Date(), 'yyyy-MM-dd'),
    });
    setError(null);
  };

  /* ---------- PDF EXPORT (Beautiful Grid Layout) ---------- */
  const exportToPDF = () => {
    setIsExporting(true);
    try {
      const doc = new jsPDF({
        orientation: 'landscape',
        unit: 'mm',
        format: 'a4',
      });

      const pageWidth = doc.internal.pageSize.getWidth();
      const pageHeight = doc.internal.pageSize.getHeight();
      const margin = 10;

      // --- 1. Header Background ---
      doc.setFillColor(21, 71, 125); // Dark Blue
      doc.rect(0, 0, pageWidth, 28, 'F');

      // --- 2. Header Text ---
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(18);
      doc.setTextColor(255, 255, 255);
      doc.text('TRAVELWINGS - PROFIT LEDGER', pageWidth / 2, 12, { align: 'center' });

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.text(`Period: ${dateRange.startDate} to ${dateRange.endDate}`, pageWidth / 2, 19, { align: 'center' });
      doc.text(`Supplier: ${selectedSupplier ? supplierLabel(selectedSupplier) : 'All Suppliers'}`, pageWidth / 2, 24, { align: 'center' });

      // --- 3. Main Data Table ---
      const head = [[
        'Date', 'Invoice #', 'Customer', 'Supplier', 
        'Voucher Details', 'Supplier Amt (Rs.)', 
        'Bill Amt (Rs.)', 'Earnings (Rs.)'
      ]];

      const body = filteredInvoices.map((entry) => {
        const list = getVouchersForInvoice(entry);
        // Format vouchers neatly inside the cell
        const voucherDetails = list.length
          ? list.map((v) => `#${v.voucherNo} (Rs.${money(v.amount)})`).join('\n')
          : '-';

        return [
          entry.date || '-',
          String(entry.invoiceNumber || '-'),
          entry.customerName || '-',
          entry.supplierName || '-',
          voucherDetails,
          money(entry.supplierAmount),
          money(entry.amount),
          money(entry.profit),
        ];
      });

      autoTable(doc, {
        head,
        body,
        startY: 32,
        margin: { left: margin, right: margin, bottom: 20 },
        theme: 'grid',
        styles: {
          font: 'helvetica',
          fontSize: 8,
          cellPadding: 2.5,
          valign: 'middle',
          lineColor: [180, 190, 200],
          lineWidth: 0.2,
          textColor: [30, 30, 30],
        },
        headStyles: {
          fillColor: [21, 71, 125],
          textColor: [255, 255, 255],
          fontStyle: 'bold',
          halign: 'center',
          lineWidth: 0.2,
        },
        alternateRowStyles: {
          fillColor: [245, 249, 255],
        },
        columnStyles: {
          0: { cellWidth: 22, halign: 'center' },
          1: { cellWidth: 30, halign: 'left' },
          2: { cellWidth: 45, halign: 'left' },
          3: { cellWidth: 35, halign: 'left' },
          4: { cellWidth: 50, halign: 'left' },
          5: { cellWidth: 30, halign: 'right' },
          6: { cellWidth: 25, halign: 'right' },
          7: { cellWidth: 25, halign: 'right', fontStyle: 'bold' },
        },
        didParseCell: (data) => {
          // Color the Earnings column
          if (data.section === 'body' && data.column.index === 7) {
            const val = parseFloat(String(data.cell.raw).replace(/,/g, ''));
            if (val < 0) {
              data.cell.styles.textColor = [183, 28, 28]; // Red for negative
            } else {
              data.cell.styles.textColor = [27, 112, 67]; // Green for positive
            }
          }
        },
        didDrawPage: (data) => {
          // Footer
          doc.setDrawColor(200, 200, 200);
          doc.setLineWidth(0.3);
          doc.line(margin, pageHeight - 12, pageWidth - margin, pageHeight - 12);
          
          doc.setFontSize(8);
          doc.setTextColor(120, 120, 120);
          doc.text('Travelwings | Profit Ledger', margin, pageHeight - 6);
          doc.text(`Page ${data.pageNumber}`, pageWidth - margin, pageHeight - 6, { align: 'right' });
        }
      });

      // --- 4. Summary Section ---
      let finalY = doc.lastAutoTable.finalY + 10;
      if (finalY + 40 > pageHeight - 15) {
        doc.addPage();
        finalY = 15;
      }

      const summaryHead = [['OVERALL CALCULATION', 'AMOUNT (Rs.)']];
      const summaryBody = [
        ['Total Bill Earnings', money(totalAmount)],
        ['Total Supplier Amount', money(totalSupplierAmount)],
        ['Total Voucher Amount', money(totalVoucherAmount)],
        ['Overall Earnings (Bill - Supplier)', money(totalProfit)],
        ['Net Payable to Supplier (Voucher - Supplier)', money(voucherDifference)],
      ];

      autoTable(doc, {
        head: summaryHead,
        body: summaryBody,
        startY: finalY,
        margin: { left: margin },
        tableWidth: 140, // Keep summary box reasonably sized
        theme: 'grid',
        styles: {
          font: 'helvetica',
          fontSize: 9,
          cellPadding: 3,
          lineColor: [180, 190, 200],
          lineWidth: 0.2,
        },
        headStyles: {
          fillColor: [70, 70, 70],
          textColor: [255, 255, 255],
          fontStyle: 'bold',
          halign: 'center',
        },
        columnStyles: {
          0: { cellWidth: 95, halign: 'left', fontStyle: 'bold' },
          1: { cellWidth: 45, halign: 'right', fontStyle: 'bold' },
        },
        didParseCell: (data) => {
          // Highlight the final row (Net Payable)
          if (data.section === 'body' && data.row.index === 4) {
            data.cell.styles.fillColor = [225, 245, 230]; // Light green
            data.cell.styles.textColor = [21, 87, 36];
          }
        }
      });

      doc.save(`profit_ledger_${dateRange.startDate}_to_${dateRange.endDate}.pdf`);
    } catch (err) {
      console.error('PDF export error:', err);
      setError('Failed to export PDF. Check if jspdf-autotable is installed.');
    } finally {
      setIsExporting(false);
    }
  };

  const inputStyle = { '& .MuiOutlinedInput-root': { borderRadius: 2, backgroundColor: '#fff' } };

  /* ---------- login gate ---------- */
  if (!authenticated) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '80vh' }}>
        <Paper sx={{ p: 5, maxWidth: 400, width: '100%', textAlign: 'center', borderRadius: 3 }}>
          <Avatar sx={{ bgcolor: '#e3f2fd', color: '#1976d2', width: 80, height: 80, mx: 'auto', mb: 3 }}>
            <Lock sx={{ fontSize: 40 }} />
          </Avatar>
          <Typography variant="h5" fontWeight="bold">Profit Ledger Access</Typography>
          <Typography color="text.secondary" sx={{ mb: 3 }}>This page is restricted to the owner only.</Typography>
          <form onSubmit={handleLogin}>
            <TextField fullWidth label="Enter Password" type="password" value={password}
              onChange={(e) => setPassword(e.target.value)} sx={{ mb: 2, ...inputStyle }} />
            {authError && <Alert severity="error" sx={{ mb: 2 }}>{authError}</Alert>}
            <Button fullWidth type="submit" variant="contained" disabled={!password}>Unlock Ledger</Button>
          </form>
        </Paper>
      </Box>
    );
  }

  /* ---------- main UI ---------- */
  return (
    <Box sx={{ maxWidth: 1600, mx: 'auto', pb: 5 }}>
      <Paper sx={{ p: 3, mb: 3, borderRadius: 3, background: 'linear-gradient(90deg,#e3f2fd,#bbdefb)' }}>
        <Typography variant="h4" fontWeight="800" color="#0d47a1">Profit Ledger</Typography>
        <Typography color="text.secondary">Supplier payments, vouchers and Overall Earnings calculation.</Typography>
      </Paper>

      {error && <Alert severity="error" sx={{ mb: 3 }} onClose={() => setError(null)}>{error}</Alert>}

      {/* FILTERS */}
      <Paper sx={{ p: 3, mb: 3, borderRadius: 3 }}>
        <Typography variant="h6" fontWeight="bold" sx={{ mb: 2 }}>
          <FilterAlt sx={{ verticalAlign: 'middle', mr: 1 }} /> Search &amp; Filter
        </Typography>

        <Grid container spacing={2}>
          <Grid size={{ xs: 12, md: 4 }}>
            <Autocomplete
              options={suppliers}
              getOptionLabel={supplierLabel}
              value={selectedSupplier}
              inputValue={supplierSearch}
              onInputChange={(e, value) => setSupplierSearch(value)}
              onChange={(e, value) => setSelectedSupplier(value)}
              isOptionEqualToValue={(a, b) => a.id === b.id}
              renderInput={(params) => (
                <TextField {...params} label="Search Supplier Name" placeholder="Select supplier" sx={inputStyle} />
              )}
            />
          </Grid>
          <Grid size={{ xs: 12, md: 3 }}>
            <TextField fullWidth type="date" label="Start Date" InputLabelProps={{ shrink: true }}
              value={dateRange.startDate}
              onChange={(e) => setDateRange({ ...dateRange, startDate: e.target.value })}
              sx={inputStyle} />
          </Grid>
          <Grid size={{ xs: 12, md: 3 }}>
            <TextField fullWidth type="date" label="End Date" InputLabelProps={{ shrink: true }}
              value={dateRange.endDate}
              onChange={(e) => setDateRange({ ...dateRange, endDate: e.target.value })}
              sx={inputStyle} />
          </Grid>
          <Grid size={{ xs: 12, md: 2 }}>
            <Button fullWidth variant="contained" onClick={applyFilters} sx={{ height: 56 }}>Apply</Button>
          </Grid>
          <Grid size={{ xs: 12 }}>
            <Button onClick={resetFilters}>Reset Filters</Button>
            <Button onClick={fetchData} disabled={loading} sx={{ ml: 1 }}>Refresh Data</Button>
          </Grid>
        </Grid>
      </Paper>

      {/* SUMMARY */}
      <Grid container spacing={2} sx={{ mb: 3 }}>
        {[
          { title: 'Total Bill Earnings', value: totalAmount, color: '#1976d2' },
          { title: 'Supplier Amount', value: totalSupplierAmount, color: '#ed6c02' },
          { title: 'Voucher Amount', value: totalVoucherAmount, color: '#7b1fa2' },
          { title: 'Overall Earnings', value: totalProfit, color: '#2e7d32' },
        ].map((item) => (
          <Grid size={{ xs: 12, sm: 6, md: 3 }} key={item.title}>
            <Paper sx={{ p: 2.5, borderRadius: 3, borderLeft: `5px solid ${item.color}` }}>
              <Typography color="text.secondary" variant="body2">{item.title}</Typography>
              <Typography variant="h5" fontWeight="bold" sx={{ mt: 1 }}>₹{money(item.value)}</Typography>
            </Paper>
          </Grid>
        ))}
      </Grid>

      {/* TABLE */}
      <Paper sx={{ p: 3, borderRadius: 3 }}>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 2, mb: 3 }}>
          <Box>
            <Typography variant="h5" fontWeight="bold">Profit Records</Typography>
            <Typography color="text.secondary" variant="body2">{filteredInvoices.length} invoice records</Typography>
          </Box>
          <Button variant="contained" color="success" startIcon={<PictureAsPdf />}
            onClick={exportToPDF} disabled={isExporting || filteredInvoices.length === 0}>
            {isExporting ? 'Exporting...' : 'Export PDF'}
          </Button>
        </Box>

        <TableContainer sx={{ overflowX: 'auto' }}>
          <Table sx={{ minWidth: 1250 }}>
            <TableHead sx={{ bgcolor: '#e3f2fd' }}>
              <TableRow>
                {['Date', 'Invoice #', 'Customer', 'Supplier', 'Payment Voucher Details',
                  'Supplier Amount (₹)', 'Bill Amount (₹)', 'Earnings (₹)'].map((h) => (
                  <TableCell key={h} sx={{ fontWeight: 'bold' }}>{h}</TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {loading ? (
                <TableRow><TableCell colSpan={8} align="center" sx={{ py: 5 }}><CircularProgress /></TableCell></TableRow>
              ) : filteredInvoices.length > 0 ? (
                filteredInvoices.map((entry) => {
                  const supplierVouchers = getVouchersForInvoice(entry);
                  return (
                    <TableRow key={entry.id} hover>
                      <TableCell>{entry.date}</TableCell>
                      <TableCell><Typography fontWeight="bold">{entry.invoiceNumber}</Typography></TableCell>
                      <TableCell>{entry.customerName || '-'}</TableCell>
                      <TableCell>{entry.supplierName || '-'}</TableCell>
                      <TableCell sx={{ minWidth: 230 }}>
                        {supplierVouchers.length > 0 ? (
                          supplierVouchers.map((v) => (
                            <Box key={v.id} sx={{ mb: 1, p: 1, borderRadius: 1, bgcolor: '#f3e5f5' }}>
                              <Typography fontWeight="bold" variant="body2">Voucher #{v.voucherNo}</Typography>
                              <Typography variant="caption" display="block">Date: {v.date}</Typography>
                              <Typography variant="body2" color="secondary.main" fontWeight="bold">₹{money(v.amount)}</Typography>
                            </Box>
                          ))
                        ) : (
                          <Typography color="text.secondary">No vouchers</Typography>
                        )}
                      </TableCell>
                      <TableCell align="right">₹{money(entry.supplierAmount)}</TableCell>
                      <TableCell align="right">₹{money(entry.amount)}</TableCell>
                      <TableCell align="right" sx={{ fontWeight: 'bold', color: entry.profit >= 0 ? 'success.main' : 'error.main' }}>
                        ₹{money(entry.profit)}
                      </TableCell>
                    </TableRow>
                  );
                })
              ) : (
                <TableRow><TableCell colSpan={8} align="center" sx={{ py: 5 }}>No records found for the selected filters.</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </TableContainer>

        <Divider sx={{ my: 3 }} />

        <Paper sx={{ p: 3, borderRadius: 2, bgcolor: '#f5f7fa' }}>
          <Typography variant="h6" fontWeight="bold" sx={{ mb: 2 }}>Overall Calculation</Typography>
          <Grid container spacing={2}>
            {[
              ['Total Bill Earnings', totalAmount],
              ['Total Supplier Amount', totalSupplierAmount],
              ['Total Voucher Amount', totalVoucherAmount],
              ['Overall Earnings', totalProfit],
            ].map(([label, value]) => (
              <Grid size={{ xs: 12, sm: 6, md: 3 }} key={label}>
                <Box>
                  <Typography variant="body2" color="text.secondary">{label}</Typography>
                  <Typography variant="h6" fontWeight="bold">₹{money(value)}</Typography>
                </Box>
              </Grid>
            ))}
          </Grid>
          <Divider sx={{ my: 2 }} />
          <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 2 }}>
            <Box>
              <Typography variant="subtitle1" fontWeight="bold">Voucher Amount − Supplier Amount</Typography>
              <Typography variant="caption" color="text.secondary">
                Final difference between voucher payments and invoice supplier costs
              </Typography>
            </Box>
            <Typography variant="h5" fontWeight="bold" color={voucherDifference >= 0 ? 'success.main' : 'error.main'}>
              ₹{money(voucherDifference)}
            </Typography>
          </Box>
        </Paper>
      </Paper>
    </Box>
  );
};

export default ProfitLedger;