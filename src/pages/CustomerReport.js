import React, { useState, useEffect, useMemo } from 'react';
import { collection, query, where, getDocs } from 'firebase/firestore';
import { db } from '../config/firebase';
import { jsPDF } from 'jspdf';
import 'jspdf-autotable';
import { format, startOfYear, endOfYear } from 'date-fns';
import {
  Box, Typography, Button, CircularProgress, Alert, Paper,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow,
  TextField, Grid, Avatar, Autocomplete
} from '@mui/material';
import {
  PictureAsPdf as PdfIcon, Person, CalendarToday,
  Warning, AccountBalanceWallet, Assessment, Search as SearchIcon,
  TableChart
} from '@mui/icons-material';
import * as XLSX from 'xlsx';

// ─── Helpers (mirror Outstanding.js) ───
const dateValue = (value) => {
  if (!value) return '';
  if (typeof value === 'string') return value.slice(0, 10);
  if (value?.toDate) return format(value.toDate(), 'yyyy-MM-dd');
  if (value instanceof Date && !Number.isNaN(value.getTime())) return format(value, 'yyyy-MM-dd');
  if (typeof value === 'object' && typeof value.seconds === 'number') {
    return format(new Date(value.seconds * 1000), 'yyyy-MM-dd');
  }
  return '';
};

const normalizeInvoiceNo = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const money = (v) => (Number(v) || 0).toFixed(2);

const CustomerReport = () => {
  const [customers, setCustomers] = useState([]);
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [outstandings, setOutstandings] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [totalOutstanding, setTotalOutstanding] = useState(0);

  const [startDate, setStartDate] = useState(format(startOfYear(new Date()), 'yyyy-MM-dd'));
  const [endDate, setEndDate] = useState(format(endOfYear(new Date()), 'yyyy-MM-dd'));

  // Load customers once
  useEffect(() => {
    const fetchCustomers = async () => {
      try {
        setLoading(true);
        const snap = await getDocs(collection(db, 'customers'));
        setCustomers(snap.docs.map(d => ({ id: d.id, ...d.data() })));
      } catch (err) {
        console.error(err);
        setError('Failed to load customers.');
      } finally {
        setLoading(false);
      }
    };
    fetchCustomers();
  }, []);

  // Load all necessary collections whenever customer / dates change
  useEffect(() => {
    if (!selectedCustomer) {
      setOutstandings([]);
      setTotalOutstanding(0);
      return;
    }

    const fetchOutstandingData = async () => {
      try {
        setLoading(true);
        setError(null);

        // Pull EVERY collection that Outstanding.js uses
        const [invSnap, recSnap, outSnap, cancSnap] = await Promise.all([
          getDocs(query(collection(db, 'invoices'), where('customerId', '==', selectedCustomer.id))),
          getDocs(query(collection(db, 'receipts'), where('customerId', '==', selectedCustomer.id))),
          getDocs(query(collection(db, 'outstandings'), where('customerId', '==', selectedCustomer.id))),
          getDocs(collection(db, 'cancellations'))
        ]);

        const invoices = invSnap.docs.map(d => ({
          id: d.id,
          ...d.data(),
          totalAmount: Number(d.data().totalAmount) || 0
        }));

        const receipts = recSnap.docs.map(d => ({ id: d.id, ...d.data() }));

        const outstandingsList = outSnap.docs.map(d => ({
          id: d.id,
          ...d.data(),
          totalAmount: Number(d.data().totalAmount) || 0,
          amountPaid: Number(d.data().amountPaid) || 0,
          remainingAmount: Number(d.data().remainingAmount) || 0
        }));

        // Manual cancellations – matched globally by invoiceNumber
        const manualCancellationMap = new Map();
        cancSnap.docs.forEach(d => {
          const data = { id: d.id, ...d.data() };
          if (data.status !== 'completed_manual') return;
          const key = normalizeInvoiceNo(data.invoiceNumber);
          if (key) manualCancellationMap.set(key, data);
        });

        const isManuallyCancelled = (inv) => {
          const key = normalizeInvoiceNo(inv?.invoiceNumber);
          return !!key && manualCancellationMap.has(key);
        };

        // ─── Same paid calculation as Outstanding.js ───
        const getInvoiceDue = (inv) => {
          const invoiceTotal = Math.max(0, Number(inv.totalAmount) || 0);
          const advancePaid  = Math.max(0, Number(inv.advanceAmount) || 0);

          const outstandingRecord = outstandingsList.find(o => o.invoiceId === inv.id);
          const outstandingPaid   = outstandingRecord
            ? Math.max(0, Number(outstandingRecord.amountPaid) || 0)
            : 0;

          const invoicePaid = Math.max(0, Number(
            inv.paidAmount ?? inv.amountPaid ?? inv.receivedAmount ?? inv.totalPaid ?? 0
          ) || 0);

          let receiptAllocated = 0;
          receipts.forEach(receipt => {
            const allocationLists =
              Array.isArray(receipt.allocations) && receipt.allocations.length
                ? receipt.allocations
                : (Array.isArray(receipt.billAllocations) ? receipt.billAllocations : []);

            allocationLists.forEach(allocation => {
              const matchesInvoice =
                String(allocation.invoiceId || allocation.billId || '') === String(inv.id) ||
                (
                  String(allocation.invoiceNumber || allocation.invoiceNo || allocation.billNumber || allocation.ref || '') !== '' &&
                  String(allocation.invoiceNumber || allocation.invoiceNo || allocation.billNumber || allocation.ref) === String(inv.invoiceNumber || '')
                );
              if (matchesInvoice) {
                receiptAllocated += Math.max(0, Number(
                  allocation.amount ?? allocation.allocatedAmount ?? allocation.paidAmount ?? allocation.receivedAmount ?? 0
                ) || 0);
              }
            });
          });

          const paid = Math.min(
            invoiceTotal,
            Math.max(outstandingPaid, invoicePaid, advancePaid + receiptAllocated)
          );

          return { paid, due: Math.max(0, invoiceTotal - paid) };
        };

        // ─── Build rows using the same filters as Outstanding ───
        const rows = invoices
          .filter(inv => inv.status !== 'cancelled')
          .filter(inv => !isManuallyCancelled(inv))
          .filter(inv => {
            const invDate = dateValue(inv.date);
            return invDate && invDate >= startDate && invDate <= endDate;
          })
          .map(inv => {
            const { paid, due } = getInvoiceDue(inv);

            const passengerDetails =
              Array.isArray(inv.passengers) && inv.passengers.length > 0
                ? inv.passengers
                    .map(p => (typeof p === 'string' ? p : p?.name || ''))
                    .filter(Boolean)
                    .join(', ') || '-'
                : '-';

            return {
              id: inv.id,
              invoiceNumber: inv.invoiceNumber || inv.id.substring(0, 8),
              date: dateValue(inv.date),
              totalAmount: Math.max(0, Number(inv.totalAmount) || 0),
              advanceAmount: Math.max(0, Number(inv.advanceAmount) || 0),
              amountPaid: paid,
              remainingAmount: due,
              passengerDetails
            };
          })
          .filter(row => row.remainingAmount > 0.009);

        rows.sort((a, b) => new Date(b.date) - new Date(a.date));

        setOutstandings(rows);
        setTotalOutstanding(rows.reduce((sum, r) => sum + r.remainingAmount, 0));
      } catch (err) {
        console.error(err);
        setError('Failed to load outstanding details.');
      } finally {
        setLoading(false);
      }
    };

    fetchOutstandingData();
  }, [selectedCustomer, startDate, endDate]);

  const dueRows = useMemo(
    () => outstandings.filter(o => o.remainingAmount > 0),
    [outstandings]
  );

  const generatePDFReport = () => {
    if (!selectedCustomer) return;

    const doc = new jsPDF();
    const pageWidth = doc.internal.pageSize.getWidth();
    let y = 20;

    doc.setFontSize(16);
    doc.setFont('helvetica', 'bold');
    doc.text('TRAVELWINGS', pageWidth / 2, y, { align: 'center' });
    y += 12;
    doc.setFontSize(12);
    doc.text('CUSTOMER OUTSTANDING REPORT', pageWidth / 2, y, { align: 'center' });
    y += 12;

    doc.setFontSize(10);
    doc.setFont('helvetica', 'normal');
    doc.text(`Name: ${selectedCustomer.name}`, 15, y); y += 6;
    doc.text(`Phone: ${selectedCustomer.phone || 'N/A'}`, 15, y); y += 6;
    doc.text(`Period: ${startDate} to ${endDate}`, 15, y); y += 10;

    const tableData = dueRows.map(o => [
      o.invoiceNumber,
      o.passengerDetails,
      o.date ? format(new Date(o.date), 'dd-MM-yyyy') : '-',
      o.totalAmount.toFixed(2),
      o.amountPaid.toFixed(2),
      o.remainingAmount.toFixed(2)
    ]);

    if (tableData.length > 0) {
      doc.autoTable({
        startY: y,
        head: [['Invoice #', 'Passenger Details', 'Date', 'Total (₹)', 'Paid (₹)', 'Due (₹)']],
        body: tableData,
        theme: 'grid',
        headStyles: { fillColor: [25, 118, 210] },
        columnStyles: {
          3: { halign: 'right' },
          4: { halign: 'right' },
          5: { halign: 'right' }
        }
      });
      y = doc.lastAutoTable.finalY + 10;
    } else {
      doc.text('No outstanding records found for this period.', 15, y);
      y += 10;
    }

    doc.setFontSize(12);
    doc.setFont('helvetica', 'bold');
    doc.text(
      `Total Outstanding: Rs. ${totalOutstanding.toFixed(2)}`,
      pageWidth - 15,
      y,
      { align: 'right' }
    );

    doc.save(
      `${selectedCustomer.name}_Outstanding_${startDate}_to_${endDate}.pdf`
    );
  };

  const exportExcel = () => {
    if (!selectedCustomer) return;

    // Build row data
    const headerRows = [
      ['TRAVELWINGS - CUSTOMER OUTSTANDING REPORT'],
      [],
      ['Customer', selectedCustomer.name],
      ['Phone', selectedCustomer.phone || 'N/A'],
      ['Period', `${startDate} to ${endDate}`],
      [],
      ['Invoice #', 'Passenger Details', 'Date', 'Total (₹)', 'Paid (₹)', 'Due (₹)']
    ];

    const transactionRows = dueRows.map(o => [
      o.invoiceNumber,
      o.passengerDetails,
      o.date ? format(new Date(o.date), 'dd-MM-yyyy') : '-',
      o.totalAmount.toFixed(2),
      o.amountPaid.toFixed(2),
      o.remainingAmount.toFixed(2)
    ]);

    const footerRows = [
      [],
      ['', '', '', '', 'Total Outstanding (₹)', totalOutstanding.toFixed(2)]
    ];

    const aoa = [...headerRows, ...transactionRows, ...footerRows];

    const worksheet = XLSX.utils.aoa_to_sheet(aoa);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Outstanding');

    // Column widths
    worksheet['!cols'] = [
      { wch: 16 }, // Invoice #
      { wch: 35 }, // Passenger Details
      { wch: 12 }, // Date
      { wch: 14 }, // Total
      { wch: 14 }, // Paid
      { wch: 14 }  // Due
    ];

    const fileName = `${selectedCustomer.name}_Outstanding_${startDate}_to_${endDate}.xlsx`;
    XLSX.writeFile(workbook, fileName);
  };

  const inputStyle = {
    '& .MuiOutlinedInput-root': {
      borderRadius: 2,
      backgroundColor: '#fff',
      '& fieldset': { borderColor: '#e0e0e0' },
      '&:hover fieldset': { borderColor: '#1976d2' }
    }
  };

  return (
    <Box sx={{ maxWidth: 1400, margin: '0 auto', pb: 4 }}>
      {/* Hero banner */}
      <Box
        sx={{
          position: 'relative', borderRadius: 3, overflow: 'hidden', mb: 4,
          px: 4, py: 2.5, display: 'flex', flexDirection: 'column',
          justifyContent: 'center', minHeight: 120,
          background: 'linear-gradient(90deg, #e3f2fd 0%, #bbdefb 100%)'
        }}
      >
        <Box
          sx={{
            position: 'absolute', right: 0, top: 0, bottom: 0, width: '70%',
            backgroundImage: "url('/travel-banner.png.png')",
            backgroundSize: 'cover', backgroundPosition: 'center right',
            maskImage: 'linear-gradient(to right, transparent 0%, black 40%)',
            WebkitMaskImage: 'linear-gradient(to right, transparent 0%, black 40%)'
          }}
        />
        <Box sx={{ zIndex: 1, maxWidth: '60%' }}>
          <Typography variant="h4" fontWeight="800" color="#0d47a1" gutterBottom>
            Customer Outstanding Report
          </Typography>
          <Typography variant="subtitle1" color="#424242" fontWeight="500">
            View customer dues, payment history, and generate detailed reports.
          </Typography>
        </Box>
      </Box>

      {error && <Alert severity="error" sx={{ mb: 3 }}>{error}</Alert>}

      {/* Filter section */}
      <Paper elevation={0} sx={{ p: 4, mb: 4, borderRadius: 3, border: '1px solid #e0e0e0' }}>
        <Box display="flex" alignItems="center" gap={2} mb={4}>
          <Avatar sx={{ bgcolor: '#1976d2', width: 56, height: 56 }}>
            <Assessment fontSize="large" />
          </Avatar>
          <Box>
            <Typography variant="h5" fontWeight="bold">
              Select Customer &amp; Date Range
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Filter to generate specific reports
            </Typography>
          </Box>
        </Box>

        <Grid container spacing={3}>
          <Grid size={{ xs: 12, md: 4 }}>
            <Typography
              variant="caption" fontWeight="bold" color="text.secondary"
              sx={{ mb: 1, display: 'flex', alignItems: 'center', gap: 0.5 }}
            >
              <Person fontSize="small" color="primary" /> Select Customer
            </Typography>
            <Autocomplete
              options={customers}
              getOptionLabel={(c) =>
                c ? `${c.name || ''}${c.phone ? ` (${c.phone})` : ''}` : ''
              }
              value={selectedCustomer}
              onChange={(_, value) => setSelectedCustomer(value || null)}
              isOptionEqualToValue={(a, b) => a?.id === b?.id}
              filterOptions={(options, { inputValue }) => {
                const term = inputValue.trim().toLowerCase();
                if (!term) return options;
                return options.filter(
                  c =>
                    (c.name || '').toLowerCase().includes(term) ||
                    (c.phone || '').toLowerCase().includes(term) ||
                    (c.email || '').toLowerCase().includes(term)
                );
              }}
              noOptionsText="No customers found"
              renderOption={(props, option) => (
                <li {...props} key={option.id}>
                  <Box>
                    <Typography variant="body2" fontWeight="500">{option.name}</Typography>
                    {option.phone && (
                      <Typography variant="caption" color="text.secondary" display="block">
                        {option.phone}
                      </Typography>
                    )}
                  </Box>
                </li>
              )}
              renderInput={(params) => (
                <TextField
                  {...params}
                  placeholder="Search customer by name / phone / email"
                  sx={inputStyle}
                  InputProps={{
                    ...params.InputProps,
                    startAdornment: (
                      <>
                        <SearchIcon sx={{ mr: 1, color: 'action.active' }} fontSize="small" />
                        {params.InputProps.startAdornment}
                      </>
                    )
                  }}
                />
              )}
            />
          </Grid>

          <Grid size={{ xs: 12, md: 4 }}>
            <Typography
              variant="caption" fontWeight="bold" color="text.secondary"
              sx={{ mb: 1, display: 'flex', alignItems: 'center', gap: 0.5 }}
            >
              <CalendarToday fontSize="small" color="success" /> Start Date
            </Typography>
            <TextField
              type="date" fullWidth value={startDate}
              onChange={e => setStartDate(e.target.value)} sx={inputStyle}
            />
          </Grid>

          <Grid size={{ xs: 12, md: 4 }}>
            <Typography
              variant="caption" fontWeight="bold" color="text.secondary"
              sx={{ mb: 1, display: 'flex', alignItems: 'center', gap: 0.5 }}
            >
              <CalendarToday fontSize="small" color="error" /> End Date
            </Typography>
            <TextField
              type="date" fullWidth value={endDate}
              onChange={e => setEndDate(e.target.value)} sx={inputStyle}
            />
          </Grid>
        </Grid>
      </Paper>

      {/* Summary + Table */}
      {selectedCustomer && (
        <>
          <Grid container spacing={3} sx={{ mb: 4 }}>
            <Grid size={{ xs: 12 }}>
              <Paper
                elevation={0}
                sx={{
                  p: 3, borderRadius: 3, border: '1px solid #e0e0e0',
                  borderLeft: '6px solid #d32f2f'
                }}
              >
                <Typography
                  variant="caption" color="text.secondary" fontWeight="bold"
                  sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}
                >
                  <Warning fontSize="small" color="error" /> Total Outstanding
                </Typography>
                <Typography variant="h4" fontWeight="900" color="error.main" sx={{ mt: 1 }}>
                  ₹{money(totalOutstanding)}
                </Typography>
              </Paper>
            </Grid>
          </Grid>

          <Paper elevation={0} sx={{ p: 4, borderRadius: 3, border: '1px solid #e0e0e0' }}>
            <Box display="flex" justifyContent="space-between" alignItems="center" mb={3}>
              <Box display="flex" alignItems="center" gap={2}>
                <Avatar sx={{ bgcolor: '#2e7d32', width: 56, height: 56 }}>
                  <AccountBalanceWallet fontSize="large" />
                </Avatar>
                <Box>
                  <Typography variant="h5" fontWeight="bold">Outstanding Invoices</Typography>
                  <Typography variant="body2" color="text.secondary">
                    Details for {selectedCustomer?.name}
                  </Typography>
                </Box>
              </Box>
              <Box display="flex" gap={2}>
                <Button
                  variant="contained"
                  startIcon={<PdfIcon />}
                  onClick={generatePDFReport}
                  sx={{
                    textTransform: 'none', bgcolor: '#2e7d32',
                    '&:hover': { bgcolor: '#1b5e20' }, px: 3
                  }}
                >
                  Download PDF
                </Button>
                <Button
                  variant="contained"
                  startIcon={<TableChart />}
                  onClick={exportExcel}
                  sx={{
                    textTransform: 'none', bgcolor: '#1565c0',
                    '&:hover': { bgcolor: '#0d47a1' }, px: 3
                  }}
                >
                  Export Excel
                </Button>
              </Box>
            </Box>

            {loading ? (
              <Box display="flex" justifyContent="center" p={3}>
                <CircularProgress />
              </Box>
            ) : (
              <TableContainer>
                <Table>
                  <TableHead sx={{ bgcolor: '#f5f5f5' }}>
                    <TableRow>
                      <TableCell sx={{ fontWeight: 'bold' }}>Invoice #</TableCell>
                      <TableCell sx={{ fontWeight: 'bold' }}>Passenger Details</TableCell>
                      <TableCell sx={{ fontWeight: 'bold' }}>Date</TableCell>
                      <TableCell sx={{ fontWeight: 'bold' }} align="right">Total (₹)</TableCell>
                      <TableCell sx={{ fontWeight: 'bold' }} align="right">Paid (₹)</TableCell>
                      <TableCell sx={{ fontWeight: 'bold' }} align="right">Due (₹)</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {dueRows.map(o => (
                      <TableRow key={o.id} hover>
                        <TableCell>
                          <Typography fontWeight="500">{o.invoiceNumber}</Typography>
                        </TableCell>
                        <TableCell>{o.passengerDetails}</TableCell>
                        <TableCell>
                          {o.date ? format(new Date(o.date), 'dd-MM-yyyy') : '-'}
                        </TableCell>
                        <TableCell align="right">{money(o.totalAmount)}</TableCell>
                        <TableCell align="right" sx={{ color: 'success.main' }}>
                          {money(o.amountPaid)}
                        </TableCell>
                        <TableCell align="right" sx={{ color: 'error.main', fontWeight: 'bold' }}>
                          {money(o.remainingAmount)}
                        </TableCell>
                      </TableRow>
                    ))}
                    {dueRows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={6} align="center" sx={{ py: 4 }}>
                          <Typography color="text.secondary">
                            No outstanding dues for this period.
                          </Typography>
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </TableContainer>
            )}
          </Paper>
        </>
      )}
    </Box>
  );
};

export default CustomerReport;