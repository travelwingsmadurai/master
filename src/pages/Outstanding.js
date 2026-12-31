import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  collection, getDocs, doc, updateDoc, addDoc, deleteDoc,
  onSnapshot, query, writeBatch
} from 'firebase/firestore';
import { db } from '../config/firebase';
import { jsPDF } from 'jspdf';
import 'jspdf-autotable';
import * as XLSX from 'xlsx';
import { format } from 'date-fns';
import {
  TextField, Button, Typography, Box, Table, TableBody,
  TableCell, TableContainer, TableHead, TableRow, Paper,
  MenuItem, IconButton, Dialog, DialogTitle, DialogContent,
  DialogActions, Alert, CircularProgress, Grid, Avatar,
  Divider, Chip, Autocomplete
} from '@mui/material';
import {
  PictureAsPdf as PictureAsPdfIcon, TableChart as TableChartIcon, Delete,
  AccountBalanceWallet, Person, Receipt,
  CalendarToday, Add, Clear, Search, Save, Print, Visibility,
  Warning
} from '@mui/icons-material';

const amountValue = value => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.round(n * 100) / 100) : 0;
};
const money = value => (Number(value) || 0).toFixed(2);
const isCashMode = mode => String(mode || '').trim().toLowerCase() === 'cash';
const allocationList = receipt => Array.isArray(receipt?.allocations) && receipt.allocations.length
  ? receipt.allocations
  : (Array.isArray(receipt?.billAllocations) ? receipt.billAllocations : []);
const allocationAmount = a => amountValue(a.amount ?? a.allocatedAmount ?? a.paidAmount ?? a.receivedAmount);
const allocationInvoiceNo = a => String(a.invoiceNumber || a.invoiceNo || a.billNumber || a.ref || '');
const resolveInvoice = (a, customerInvoices) => {
  const id = String(a.invoiceId || a.billId || '');
  const exact = id && customerInvoices.find(inv => inv.id === id);
  if (exact) return exact;
  const number = allocationInvoiceNo(a);
  const matches = number ? customerInvoices.filter(inv => String(inv.invoiceNumber || '') === number) : [];
  return matches.length === 1 ? matches[0] : undefined;
};

// Cash and other receipts represent credits, not debits. Only identified
// invoice allocations reduce invoice dues; excess is a separate customer credit.
const buildReceiptCredits = (invoices, receipts) => {
  const groups = new Map();
  const invoicesById = new Map(invoices.map(inv => [String(inv.id), inv]));
  const paid = new Map();
  for (const inv of invoices) {
    if (!groups.has(inv.customerId)) groups.set(inv.customerId, []);
    groups.get(inv.customerId).push(inv);
  }
  for (const receipt of receipts) {
    for (const a of allocationList(receipt)) {
      const invoice = receipt.customerId
        ? resolveInvoice(a, groups.get(receipt.customerId) || [])
        : invoicesById.get(String(a.invoiceId || a.billId || ''));
      if (!invoice) continue;
      paid.set(invoice.id, amountValue((paid.get(invoice.id) || 0) + allocationAmount(a)));
    }
  }
  return paid;
};

// Paid may appear both in outstandings.amountPaid and the receipt allocations.
// Take the cumulative maximum, never sum the same cash payment twice.
const calculateInvoiceBalance = (inv, outstandingRecord, receiptAllocated = 0) => {
  const total = amountValue(inv.totalAmount ?? inv.ticketPrice ?? 0);
  const advance = amountValue(inv.advanceAmount);
  const invoicePaid = amountValue(inv.paidAmount ?? inv.amountPaid ?? inv.receivedAmount ?? inv.totalPaid);
  const outstandingPaid = amountValue(outstandingRecord?.amountPaid);
  const paid = Math.min(total, Math.max(outstandingPaid, invoicePaid, advance + amountValue(receiptAllocated)));
  return { total, paid: amountValue(paid), due: amountValue(total - paid) };
};

const dateValue = (value) => {
  if (!value) return '';
  if (typeof value === 'string') return value.slice(0, 10);
  if (value?.toDate) return format(value.toDate(), 'yyyy-MM-dd');
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return format(value, 'yyyy-MM-dd');
  }
  if (typeof value === 'object' && typeof value.seconds === 'number') {
    return format(new Date(value.seconds * 1000), 'yyyy-MM-dd');
  }
  return '';
};

// Normalize invoice numbers so "INV-123", "INV 123", "inv123" all match
const normalizeInvoiceNo = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

const Outstanding = () => {
  const today = format(new Date(), 'yyyy-MM-dd');
  const [customers, setCustomers] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [receipts, setReceipts] = useState([]);
  const [outstandings, setOutstandings] = useState([]);
  const [cancellations, setCancellations] = useState([]);
  const [selectedCustomer, setSelectedCustomer] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState(today);
  const [paymentDate, setPaymentDate] = useState(today);
  const [allocations, setAllocations] = useState({});
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [outstandingToDelete, setOutstandingToDelete] = useState(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showAllOutstanding, setShowAllOutstanding] = useState(false);
  const [savedReportView, setSavedReportView] = useState(null);
  const [outstandingSearch, setOutstandingSearch] = useState('');
  const [savedReports, setSavedReports] = useState([]);

  const fetchInitialData = useCallback(async () => {
    try {
      setLoading(true);
      const [customerSnap, invoiceSnap] = await Promise.all([
        getDocs(collection(db, 'customers')),
        getDocs(collection(db, 'invoices'))
      ]);
      setCustomers(customerSnap.docs.map(d => ({ ...d.data(), id: d.id })));
      setInvoices(invoiceSnap.docs.map(d => ({
        ...d.data(),
        id: d.id,
        totalAmount: amountValue(d.data().totalAmount ?? d.data().ticketPrice ?? 0)
      })));
    } catch (e) {
      console.error('Error fetching outstanding data:', e);
      setError('Failed to load customers and invoices. Please try again.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchInitialData();
    const stopOutstandings = onSnapshot(query(collection(db, 'outstandings')), snap => {
      setOutstandings(snap.docs.map(d => ({
        ...d.data(),
        id: d.id,
        totalAmount: Number(d.data().totalAmount) || 0,
        amountPaid: Number(d.data().amountPaid) || 0,
        remainingAmount: Number(d.data().remainingAmount) || 0
      })));
    }, e => {
      console.error('Outstanding listener error:', e);
      setError('Unable to load outstanding payment records.');
    });
    const stopInvoices = onSnapshot(query(collection(db, 'invoices')), snap => {
      setInvoices(snap.docs.map(d => ({
        ...d.data(),
        id: d.id,
        totalAmount: Number(d.data().totalAmount ?? d.data().ticketPrice ?? 0)
      })));
    }, e => console.error('Invoice listener error:', e));
    const stopReports = onSnapshot(collection(db, 'outstandingReports'), snap => {
      setSavedReports(snap.docs.map(d => ({ ...d.data(), id: d.id }))
        .sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || ''))));
    }, e => console.error('Outstanding report listener error:', e));
    const stopReceipts = onSnapshot(collection(db, 'receipts'), snap => {
      setReceipts(snap.docs.map(d => ({ ...d.data(), id: d.id })));
    }, e => console.error('Receipt listener error:', e));

    // Listen to cancellations (manual + invoice) so we can exclude matched invoices
    const stopCancellations = onSnapshot(collection(db, 'cancellations'), snap => {
      setCancellations(snap.docs.map(d => ({ ...d.data(), id: d.id })));
    }, e => console.error('Cancellations listener error:', e));

    return () => {
      stopOutstandings();
      stopInvoices();
      stopReports();
      stopReceipts();
      stopCancellations();
    };
  }, [fetchInitialData]);

  const manualCancellations = useMemo(
    () => cancellations
      .filter(c => c.status === 'completed_manual')
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))),
    [cancellations]
  );

  const manualCancellationMap = useMemo(() => {
    const map = new Map();
    manualCancellations.forEach(mc => {
      const key = normalizeInvoiceNo(mc.invoiceNumber);
      if (key) map.set(key, mc);
    });
    return map;
  }, [manualCancellations]);

  const isInvoiceManuallyCancelled = useCallback((inv) => {
    const key = normalizeInvoiceNo(inv?.invoiceNumber);
    return !!key && manualCancellationMap.has(key);
  }, [manualCancellationMap]);

  const manualCancelledInvoiceNumbers = useMemo(
    () => new Set(manualCancellationMap.keys()),
    [manualCancellationMap]
  );

  const manualCancellationsTotalNetRefund = manualCancellations.reduce(
    (sum, mc) => sum + (Number(mc.netRefundAmount) || 0), 0
  );

  const consolidatedOutstandings = useMemo(() => {
    const map = new Map();
    [...outstandings]
      .filter(record => {
        const inv = invoices.find(i => i.id === record.invoiceId);
        if (!inv) return true;
        return inv.status !== 'cancelled' && !isInvoiceManuallyCancelled(inv);
      })
      .sort((a, b) => dateValue(a.date).localeCompare(dateValue(b.date)))
      .forEach(record => map.set(record.invoiceId, record));
    return [...map.values()];
  }, [outstandings, invoices, isInvoiceManuallyCancelled]);

  const receiptCredits = useMemo(() => buildReceiptCredits(invoices, receipts), [invoices, receipts]);

  const outstandingRecordsByInvoice = useMemo(
    () => new Map(consolidatedOutstandings.map(record => [record.invoiceId, record])),
    [consolidatedOutstandings]
  );

  const getInvoiceDue = (inv) => {
    const outstandingRecord = outstandingRecordsByInvoice.get(inv.id);
    const receiptAllocated = receiptCredits.get(inv.id) || 0;
    return { ...calculateInvoiceBalance(inv, outstandingRecord, receiptAllocated), outstandingRecord };
  };

  const overdueDaysFor = (invoiceDate) => {
    const billDate = dateValue(invoiceDate);
    if (!billDate) return 0;
    const start = new Date(`${billDate}T00:00:00`);
    const now = new Date(`${today}T00:00:00`);
    return Math.max(0, Math.floor((now - start) / 86400000));
  };

  const buildAllOutstandingRows = () => invoices
    .filter(inv => inv.status !== 'cancelled')
    .filter(inv => !isInvoiceManuallyCancelled(inv))
    .map(inv => {
      const { paid, due } = getInvoiceDue(inv);
      const customer = customers.find(c => c.id === inv.customerId);
      const invoiceDate = dateValue(inv.date || inv.invoiceDate || inv.createdAt);
      const dueDate = invoiceDate;
      const overdueDays = overdueDaysFor(dueDate);
      return {
        invoiceId: inv.id,
        invoiceNumber: inv.invoiceNumber || inv.id,
        customerId: inv.customerId || '',
        customerName: customer?.name || inv.customerName || 'Unknown Customer',
        phone: customer?.phone || inv.customerPhone || '',
        invoiceDate,
        dueDate,
        totalAmount: Number(inv.totalAmount) || 0,
        amountPaid: paid,
        remainingAmount: due,
        overdueDays,
        overdueLabel: overdueDays > 0 ? `Overdue Day ${overdueDays}` : 'Not overdue'
      };
    })
    .filter(row => row.remainingAmount > 0.009)
    .sort((a, b) => b.overdueDays - a.overdueDays || a.customerName.localeCompare(b.customerName));

  // Live views and exports update whenever invoice/receipt/payment snapshots change.
  // Opening a previously saved report intentionally shows its historical figures.
  const liveOutstandingRows = useMemo(() => buildAllOutstandingRows(),
    [invoices, customers, receiptCredits, outstandingRecordsByInvoice, isInvoiceManuallyCancelled, today]);
  const allOutstandingRows = savedReportView ? savedReportView.rows : liveOutstandingRows;
  const viewAsOfDate = savedReportView ? savedReportView.asOfDate : today;

  const refreshAllOutstanding = () => {
    setSavedReportView(null);
    setShowAllOutstanding(true);
    if (!liveOutstandingRows.length) setSuccess('No unpaid invoice balances were found.');
  };

  // Older unallocated cash cannot safely be matched to invoices automatically:
  // the payment might already have been entered as a manual adjustment.
  const historicalCashToReview = useMemo(() => receipts.filter(receipt => {
    if (!isCashMode(receipt.paymentMode) || receipt.cashAllocationPolicy === 'invoice_credit_v1') return false;
    const allocated = allocationList(receipt).reduce((sum, a) => sum + allocationAmount(a), 0);
    if (amountValue(receipt.amount) - allocated <= 0.009) return false;
    const receiptDate = dateValue(receipt.date);
    return receipt.customerId && liveOutstandingRows.some(row => row.customerId === receipt.customerId &&
      (!receiptDate || !row.invoiceDate || row.invoiceDate <= receiptDate));
  }), [receipts, liveOutstandingRows]);

  const filteredAllOutstanding = allOutstandingRows.filter(row => {
    const q = outstandingSearch.trim().toLowerCase();
    return !q || [row.customerName, row.phone, row.invoiceNumber]
      .some(value => String(value || '').toLowerCase().includes(q));
  });

  const allOutstandingTotal = allOutstandingRows.reduce((sum, row) => sum + row.remainingAmount, 0);

  const saveOutstandingReport = async () => {
    const rows = liveOutstandingRows;
    if (!rows.length) {
      setError('There are no outstanding balances to save.');
      return;
    }
    try {
      setSaving(true);
      const report = {
        title: `Outstanding Report - ${today}`,
        asOfDate: today,
        totalBills: rows.length,
        totalOutstanding: rows.reduce((sum, row) => sum + row.remainingAmount, 0),
        rows,
        savedAt: new Date().toISOString()
      };
      await addDoc(collection(db, 'outstandingReports'), report);
      setSavedReportView(null);
      setShowAllOutstanding(true);
      setSuccess('Outstanding report saved successfully.');
    } catch (e) {
      console.error('Save outstanding report error:', e);
      setError('Unable to save the outstanding report.');
    } finally {
      setSaving(false);
    }
  };

  const exportOutstandingRowsPDF = (rows, filename = 'outstanding_report', asOfDate = today) => {
    const exportDate = dateValue(asOfDate) || today;
    const pdf = new jsPDF({ orientation: 'landscape' });
    const total = rows.reduce((sum, row) => sum + Number(row.remainingAmount || 0), 0);
    pdf.setFontSize(16);
    pdf.setFont('helvetica', 'bold');
    pdf.text('OUTSTANDING PAYMENTS REPORT', 148, 14, { align: 'center' });
    pdf.setFontSize(9);
    pdf.setFont('helvetica', 'normal');
    pdf.text(`As of ${exportDate} | Total outstanding: INR ${money(total)}`, 148, 21, { align: 'center' });
    pdf.autoTable({
      startY: 27,
      head: [['Customer', 'Phone', 'Invoice No.', 'Invoice Date', 'Due Date', 'Invoice Amount', 'Paid', 'Pending', 'Overdue']],
      body: rows.map(row => [
        row.customerName, row.phone || '-', row.invoiceNumber, row.invoiceDate || '-', row.dueDate || '-',
        money(row.totalAmount), money(row.amountPaid), money(row.remainingAmount),
        row.overdueDays > 0 ? `Day ${row.overdueDays}` : 'Not overdue'
      ]),
      foot: [['', '', '', '', '', '', '', `TOTAL ${money(total)}`, '']],
      theme: 'grid',
      styles: { fontSize: 8, cellPadding: 2 },
      headStyles: { fillColor: [25, 75, 130] },
      columnStyles: { 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' } }
    });
    pdf.save(`${filename}_${exportDate.replace(/-/g, '')}.pdf`);
  };

  // Export the same rows as the PDF, in a genuine Excel (.xlsx) workbook.
  const exportOutstandingRowsExcel = (rows, filename = 'outstanding_report', asOfDate = today) => {
    if (!Array.isArray(rows) || rows.length === 0) {
      setError('There are no outstanding balances to export.');
      return;
    }

    try {
      const numeric = value => {
        const number = Number(value);
        return Number.isFinite(number) ? Number(number.toFixed(2)) : 0;
      };

      const total = key => Number(rows.reduce((sum, row) => sum + numeric(row[key]), 0).toFixed(2));

      const excelRows = [
        ['Customer', 'Phone', 'Invoice No.', 'Invoice Date', 'Due Date',
          'Invoice Amount (INR)', 'Paid (INR)', 'Pending (INR)', 'Overdue'],
        ...rows.map(row => [
          String(row.customerName || ''),
          // Preserve leading zeros and long invoice references as Excel text.
          String(row.phone ?? ''),
          String(row.invoiceNumber ?? ''),
          dateValue(row.invoiceDate) || '',
          dateValue(row.dueDate) || '',
          numeric(row.totalAmount),
          numeric(row.amountPaid),
          numeric(row.remainingAmount),
          Number(row.overdueDays) > 0 ? `Overdue Day ${row.overdueDays}` : 'Not overdue'
        ]),
        ['TOTAL', '', '', '', '', total('totalAmount'), total('amountPaid'), total('remainingAmount'), '']
      ];

      const worksheet = XLSX.utils.aoa_to_sheet(excelRows);

      worksheet['!cols'] = [
        { wch: 28 }, { wch: 19 }, { wch: 21 }, { wch: 15 }, { wch: 15 },
        { wch: 23 }, { wch: 17 }, { wch: 19 }, { wch: 23 }
      ];

      // Filter only the invoice rows, keeping the totals outside the filter.
      worksheet['!autofilter'] = { ref: `A1:I${rows.length + 1}` };

      // Keep financial values numeric and display two decimal places in Excel.
      for (let row = 1; row < excelRows.length; row++) {
        for (let col = 5; col <= 7; col++) {
          const address = XLSX.utils.encode_cell({ r: row, c: col });
          if (worksheet[address]) worksheet[address].z = '#,##0.00';
        }
      }

      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Outstanding Payments');

      const exportDate = dateValue(asOfDate) || today;
      XLSX.writeFile(workbook, `${filename}_${exportDate.replace(/-/g, '')}.xlsx`);
      setError('');
      setSuccess('Outstanding report exported to Excel successfully.');
    } catch (e) {
      console.error('Excel export failed:', e);
      setSuccess('');
      setError('Unable to export the outstanding report to Excel. Please try again.');
    }
  };

  const printOutstandingRows = (rows, asOfDate = today) => {
    const exportDate = dateValue(asOfDate) || today;
    const total = rows.reduce((sum, row) => sum + Number(row.remainingAmount || 0), 0);
    const win = window.open('', '_blank');
    if (!win) {
      setError('Please allow pop-ups to print the outstanding report.');
      return;
    }
    const html = `<html><head><title>Outstanding Report</title><style>
      body{font-family:Arial,sans-serif;padding:24px;color:#222}
      h2{text-align:center;margin-bottom:5px}p{text-align:center;margin-top:0}
      table{width:100%;border-collapse:collapse;margin-top:20px}
      th,td{border:1px solid #bbb;padding:7px;font-size:11px;text-align:left}
      th{background:#eaf1f8} .num{text-align:right}
    </style></head><body><h2>OUTSTANDING PAYMENTS REPORT</h2>
    <p>As of ${exportDate} | Total outstanding: ₹${money(total)}</p>
    <table><thead><tr><th>Customer</th><th>Phone</th><th>Invoice No.</th><th>Invoice Date</th><th>Due Date</th><th>Invoice Amount</th><th>Paid</th><th>Pending</th><th>Overdue</th></tr></thead>
    <tbody>${rows.map(row => `<tr><td>${row.customerName}</td><td>${row.phone || '-'}</td><td>${row.invoiceNumber}</td><td>${row.invoiceDate || '-'}</td><td>${row.dueDate || '-'}</td><td class="num">${money(row.totalAmount)}</td><td class="num">${money(row.amountPaid)}</td><td class="num">${money(row.remainingAmount)}</td><td>${row.overdueDays > 0 ? `Day ${row.overdueDays}` : 'Not overdue'}</td></tr>`).join('')}</tbody></table>
    <script>window.onload=()=>window.print()</script></body></html>`;
    win.document.write(html);
    win.document.close();
  };

  const invoiceRows = useMemo(() => {
    if (!selectedCustomer || !fromDate || !toDate || fromDate > toDate) return [];
    return invoices
      .filter(inv => {
        const invDate = dateValue(inv.date || inv.invoiceDate || inv.createdAt);
        return inv.customerId === selectedCustomer &&
          inv.status !== 'cancelled' &&
          !isInvoiceManuallyCancelled(inv) &&
          invDate >= fromDate && invDate <= toDate;
      })
      .map(inv => {
        const { paid, due, outstandingRecord } = getInvoiceDue(inv);
        return {
          ...inv, paid, due, outstandingRecord,
          advance: Math.max(0, Number(inv.advanceAmount) || 0),
          overdueDays: overdueDaysFor(inv.date || inv.invoiceDate || inv.createdAt),
          dueDate: dateValue(inv.date || inv.invoiceDate || inv.createdAt)
        };
      })
      .filter(inv => inv.due > 0.009)
      .sort((a, b) => dateValue(a.date).localeCompare(dateValue(b.date)));
  }, [selectedCustomer, fromDate, toDate, invoices, consolidatedOutstandings, receipts, isInvoiceManuallyCancelled]);

  const totalDueShown = invoiceRows.reduce((sum, inv) => sum + inv.due, 0);
  const totalAllocated = invoiceRows.reduce(
    (sum, inv) => sum + Math.max(0, Number(allocations[inv.id]) || 0), 0
  );

  const customerName = customers.find(c => c.id === selectedCustomer)?.name || '';

  const handleCustomerChange = (value) => {
    setSelectedCustomer(value?.id || '');
    setAllocations({});
    setError('');
    setSuccess('');
  };

  const handleAllocationChange = (invoiceId, value) => {
    setAllocations(prev => ({ ...prev, [invoiceId]: value }));
    setError('');
    setSuccess('');
  };

  const clearSelection = () => {
    setSelectedCustomer('');
    setFromDate('');
    setToDate(today);
    setPaymentDate(today);
    setAllocations({});
    setError('');
    setSuccess('');
  };

  const handleSavePayment = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (!selectedCustomer) return setError('Please select a customer.');
    if (!fromDate || !toDate) return setError('Please select both From Date and To Date.');
    if (fromDate > toDate) return setError('From Date cannot be later than To Date.');
    if (!paymentDate) return setError('Please select the payment date.');

    const selectedRows = invoiceRows
      .map(inv => ({ ...inv, allocation: Number(allocations[inv.id]) || 0 }))
      .filter(inv => inv.allocation > 0);

    if (!selectedRows.length) {
      return setError('Enter an adjustment amount against at least one outstanding bill.');
    }

    for (const inv of selectedRows) {
      if (!Number.isFinite(inv.allocation) || inv.allocation <= 0) {
        return setError(`Enter a valid adjustment for invoice ${inv.invoiceNumber || inv.id}.`);
      }
      if (inv.allocation - inv.due > 0.009) {
        return setError(
          `Adjustment for ${inv.invoiceNumber || inv.id} exceeds its due amount of ₹${money(inv.due)}.`
        );
      }
    }

    try {
      setSaving(true);
      const batch = writeBatch(db);

      selectedRows.forEach(inv => {
        const newPaid = inv.paid + inv.allocation;
        const remaining = Math.max(0, inv.totalAmount - newPaid);
        const data = {
          customerId: selectedCustomer,
          customerName,
          invoiceId: inv.id,
          totalAmount: inv.totalAmount,
          amountPaid: newPaid,
          remainingAmount: remaining,
          date: paymentDate
        };

        if (inv.outstandingRecord) {
          batch.update(doc(db, 'outstandings', inv.outstandingRecord.id), data);
        } else {
          const newRef = doc(collection(db, 'outstandings'));
          batch.set(newRef, data);
        }

        batch.update(doc(db, 'invoices', inv.id), {
          status: remaining <= 0.009 ? 'paid' : 'partially_paid'
        });

        outstandings
          .filter(o => o.invoiceId === inv.id && o.id !== inv.outstandingRecord?.id)
          .forEach(duplicate => batch.delete(doc(db, 'outstandings', duplicate.id)));
      });

      await batch.commit();
      setAllocations({});
      setSuccess(`Payment adjustment of ₹${money(selectedRows.reduce((s, r) => s + r.allocation, 0))} saved across ${selectedRows.length} bill(s).`);
    } catch (e) {
      console.error('Error saving payment allocation:', e);
      setError(e.message || 'Failed to save payment adjustments.');
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!outstandingToDelete) return;
    if ((receiptCredits.get(outstandingToDelete.invoiceId) || 0) > 0.009) {
      setDeleteDialogOpen(false);
      setOutstandingToDelete(null);
      setError('This balance includes a receipt payment. Edit or delete the receipt in Receipt Management rather than removing the cumulative payment here.');
      return;
    }
    try {
      setSaving(true);
      await deleteDoc(doc(db, 'outstandings', outstandingToDelete.id));
      const invoice = invoices.find(i => i.id === outstandingToDelete.invoiceId);
      if (invoice) {
        await updateDoc(doc(db, 'invoices', invoice.id), { status: 'active' });
      }
      setDeleteDialogOpen(false);
      setOutstandingToDelete(null);
      setSuccess('Outstanding payment record deleted.');
    } catch (e) {
      setError('Failed to delete record.');
    } finally {
      setSaving(false);
    }
  };

  const generatePDF = () => {
    exportOutstandingRowsPDF(liveOutstandingRows, 'outstanding_records');
  };

  const generateExcel = () => {
    exportOutstandingRowsExcel(liveOutstandingRows, 'outstanding_records');
  };

  const summary = invoices
    .filter(inv => inv.status !== 'cancelled')
    .filter(inv => !isInvoiceManuallyCancelled(inv))
    .reduce((acc, inv) => {
      const { paid, due } = getInvoiceDue(inv);
      acc.total += Number(inv.totalAmount) || 0;
      acc.paid += paid;
      acc.remaining += due;
      return acc;
    }, { total: 0, paid: 0, remaining: 0 });

  const inputStyle = {
    '& .MuiOutlinedInput-root': {
      borderRadius: 2,
      backgroundColor: '#fff'
    }
  };

  return (
    <Box sx={{ maxWidth: 1500, mx: 'auto', pb: 4 }}>
      <Box sx={{
        borderRadius: 3, overflow: 'hidden', mb: 3, px: 4, py: 3,
        background: 'linear-gradient(90deg, #e3f2fd 0%, #bbdefb 100%)'
      }}>
        <Typography variant="h4" fontWeight={800} color="#0d47a1">
          Outstanding Management
        </Typography>
        <Typography variant="body1" color="text.secondary">
          Select a customer and bill date range, review the outstanding bills, allocate the payment, and save in one step.
        </Typography>
      </Box>

      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError('')}>{error}</Alert>}
      {success && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setSuccess('')}>{success}</Alert>}

      {historicalCashToReview.length > 0 && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          {historicalCashToReview.length} older cash receipt(s) have unallocated credit and may relate to unpaid bills.
          In Receipt Management, edit the receipt, verify that the payment was not already entered here, and allocate it to the correct invoice(s).
          These payments are not new debts; do not apply them twice.
        </Alert>
      )}

      {/* Manual cancellations info banner */}
      {manualCancellations.length > 0 && (
        <Alert
          severity="warning"
          icon={<Warning />}
          sx={{ mb: 2 }}
        >
          <strong>{manualCancellations.length}</strong> manual cancellation record(s) detected.
          Any invoice matching these numbers is <strong>excluded</strong> from outstanding totals.
          Total net refunds issued: <strong>₹{money(manualCancellationsTotalNetRefund)}</strong>.
        </Alert>
      )}

      <Paper elevation={0} sx={{ p: { xs: 2, md: 3 }, mb: 3, border: '1px solid #e0e0e0', borderRadius: 3 }}>
        <Box display="flex" alignItems="center" gap={2} mb={2}>
          <Avatar sx={{ bgcolor: '#1976d2', width: 48, height: 48 }}>
            <AccountBalanceWallet />
          </Avatar>
          <Box>
            <Typography variant="h5" fontWeight="bold">Bill Matching & Payment Adjustment</Typography>
            <Typography variant="body2" color="text.secondary">
              Step 1: Select customer · Step 2: Choose bill dates · Step 3: Enter bill-wise adjustment · Step 4: Save payment
            </Typography>
          </Box>
        </Box>

        <Grid container spacing={2} alignItems="end">
          <Grid size={{ xs: 12, md: 4 }}>
            <Typography variant="caption" fontWeight="bold" color="text.secondary">
              <Person fontSize="inherit" /> SELECT CUSTOMER *
            </Typography>
            <Autocomplete
              options={customers.filter(c => c.isActive !== false || c.id === selectedCustomer)}
              getOptionLabel={(c) =>
                c ? `${c.name || ''}${c.phone ? ` (${c.phone})` : ''}` : ''
              }
              value={customers.find(c => c.id === selectedCustomer) || null}
              onChange={(_, value) => handleCustomerChange(value)}
              isOptionEqualToValue={(a, b) => a?.id === b?.id}
              disabled={loading}
              filterOptions={(options, { inputValue }) => {
                const term = inputValue.trim().toLowerCase();
                if (!term) return options;
                return options.filter(c =>
                  (c.name || '').toLowerCase().includes(term) ||
                  (c.phone || '').toLowerCase().includes(term) ||
                  (c.email || '').toLowerCase().includes(term)
                );
              }}
              noOptionsText="No customers found"
              renderOption={(props, option) => (
                <li {...props} key={option.id}>
                  <Box>
                    <Typography variant="body2" fontWeight="500">
                      {option.name}{option.isActive === false ? ' [Inactive]' : ''}
                    </Typography>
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
                        <Search sx={{ mr: 1, color: 'action.active' }} fontSize="small" />
                        {params.InputProps.startAdornment}
                      </>
                    )
                  }}
                />
              )}
            />
          </Grid>
          <Grid size={{ xs: 12, sm: 6, md: 2 }}>
            <Typography variant="caption" fontWeight="bold" color="text.secondary">FROM DATE *</Typography>
            <TextField
              type="date" fullWidth value={fromDate} onChange={e => {
                setFromDate(e.target.value);
                setAllocations({});
              }}
              sx={inputStyle} InputLabelProps={{ shrink: true }}
            />
          </Grid>
          <Grid size={{ xs: 12, sm: 6, md: 2 }}>
            <Typography variant="caption" fontWeight="bold" color="text.secondary">TO DATE *</Typography>
            <TextField
              type="date" fullWidth value={toDate} onChange={e => {
                setToDate(e.target.value);
                setAllocations({});
              }}
              sx={inputStyle} InputLabelProps={{ shrink: true }} inputProps={{ min: fromDate || undefined }}
            />
          </Grid>
          <Grid size={{ xs: 12, sm: 6, md: 2 }}>
            <Typography variant="caption" fontWeight="bold" color="text.secondary">PAYMENT DATE *</Typography>
            <TextField
              type="date" fullWidth value={paymentDate} onChange={e => setPaymentDate(e.target.value)}
              sx={inputStyle} InputLabelProps={{ shrink: true }}
            />
          </Grid>
          <Grid size={{ xs: 12, sm: 6, md: 2 }}>
            <Button fullWidth variant="outlined" startIcon={<Clear />} onClick={clearSelection} sx={{ height: 56, textTransform: 'none' }}>
              Clear
            </Button>
          </Grid>
        </Grid>

        <Divider sx={{ my: 3 }} />

        <Box display="flex" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1} mb={2}>
          <Box>
            <Typography variant="h6" fontWeight="bold">Outstanding Bill Matching</Typography>
            <Typography variant="body2" color="text.secondary">
              {selectedCustomer && fromDate && toDate
                ? `${customerName} · Bills dated ${fromDate} to ${toDate}`
                : 'Select a customer and both dates to display matching outstanding bills.'}
            </Typography>
          </Box>
          {invoiceRows.length > 0 && <Chip color="info" label={`${invoiceRows.length} outstanding bill(s)`} />}
        </Box>

        <TableContainer component={Paper} variant="outlined" sx={{ borderRadius: 2 }}>
          <Table size="small">
            <TableHead sx={{ bgcolor: '#f4f7fb' }}>
              <TableRow>
                <TableCell sx={{ fontWeight: 'bold' }}>Invoice Date</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }}>Due Date</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }}>Overdue</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }}>Invoice No.</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }} align="right">Bill Amount (₹)</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }} align="right">Advance (₹)</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }} align="right">Previously Paid (₹)</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }} align="right">Outstanding (₹)</TableCell>
                <TableCell sx={{ fontWeight: 'bold', minWidth: 170 }} align="right">Adjustment Now (₹)</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }} align="right">Balance After (₹)</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {invoiceRows.map(inv => {
                const amount = Math.max(0, Number(allocations[inv.id]) || 0);
                const after = Math.max(0, inv.due - amount);
                return (
                  <TableRow key={inv.id} hover>
                    <TableCell>{dateValue(inv.date) || '-'}</TableCell>
                    <TableCell>{inv.dueDate || dateValue(inv.date) || '-'}</TableCell>
                    <TableCell>
                      <Chip size="small" color={inv.overdueDays > 0 ? 'error' : 'success'}
                        label={inv.overdueDays > 0 ? `Day ${inv.overdueDays}` : 'Not overdue'} />
                    </TableCell>
                    <TableCell>
                      <Typography fontWeight={600}>{inv.invoiceNumber || inv.id.slice(0, 8)}</Typography>
                    </TableCell>
                    <TableCell align="right">{money(inv.totalAmount)}</TableCell>
                    <TableCell align="right" sx={{ color: 'info.main' }}>{money(inv.advance)}</TableCell>
                    <TableCell align="right" sx={{ color: 'success.main' }}>{money(inv.paid)}</TableCell>
                    <TableCell align="right" sx={{ color: 'error.main', fontWeight: 'bold' }}>{money(inv.due)}</TableCell>
                    <TableCell align="right">
                      <TextField
                        type="number" size="small" value={allocations[inv.id] ?? ''}
                        onChange={e => handleAllocationChange(inv.id, e.target.value)}
                        inputProps={{ min: 0, max: inv.due, step: '0.01' }}
                        placeholder="0.00" sx={{ width: 145 }}
                      />
                    </TableCell>
                    <TableCell align="right" sx={{ fontWeight: 'bold', color: after > 0.009 ? 'error.main' : 'success.main' }}>
                      {money(after)}
                    </TableCell>
                  </TableRow>
                );
              })}
              {selectedCustomer && fromDate && toDate && fromDate <= toDate && invoiceRows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={10} align="center" sx={{ py: 4 }}>
                    No outstanding bills found for this customer in the selected date range.
                  </TableCell>
                </TableRow>
              )}
              {(!selectedCustomer || !fromDate || !toDate) && (
                <TableRow>
                  <TableCell colSpan={10} align="center" sx={{ py: 4, color: 'text.secondary' }}>
                    Choose customer, From Date and To Date to load bill matching.
                  </TableCell>
                </TableRow>
              )}
              {fromDate && toDate && fromDate > toDate && (
                <TableRow>
                  <TableCell colSpan={10} align="center" sx={{ py: 3, color: 'error.main' }}>
                    From Date must be earlier than or equal to To Date.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </TableContainer>

        <Grid container spacing={2} sx={{ mt: 2 }}>
          <Grid size={{ xs: 12, sm: 4 }}>
            <Paper variant="outlined" sx={{ p: 2, borderRadius: 2 }}>
              <Typography variant="caption" color="text.secondary">Total Outstanding in Date Range</Typography>
              <Typography variant="h6" fontWeight="bold" color="error.main">₹{money(totalDueShown)}</Typography>
            </Paper>
          </Grid>
          <Grid size={{ xs: 12, sm: 4 }}>
            <Paper variant="outlined" sx={{ p: 2, borderRadius: 2 }}>
              <Typography variant="caption" color="text.secondary">Total Adjustment / Payment</Typography>
              <Typography variant="h6" fontWeight="bold" color="success.main">₹{money(totalAllocated)}</Typography>
            </Paper>
          </Grid>
          <Grid size={{ xs: 12, sm: 4 }}>
            <Paper variant="outlined" sx={{ p: 2, borderRadius: 2 }}>
              <Typography variant="caption" color="text.secondary">Remaining After Adjustment</Typography>
              <Typography variant="h6" fontWeight="bold">₹{money(Math.max(0, totalDueShown - totalAllocated))}</Typography>
            </Paper>
          </Grid>
        </Grid>

        <Box display="flex" justifyContent="flex-end" mt={3}>
          <Button
            variant="contained" size="large" onClick={handleSavePayment}
            disabled={saving || loading || invoiceRows.length === 0 || totalAllocated <= 0}
            startIcon={saving ? <CircularProgress size={18} color="inherit" /> : <Add />}
            sx={{ textTransform: 'none', px: 4 }}
          >
            {saving ? 'Saving...' : 'Save Payment Adjustment'}
          </Button>
        </Box>
      </Paper>

      <Paper elevation={0} sx={{ p: { xs: 2, md: 3 }, mb: 3, border: '1px solid #d7e2ef', borderRadius: 3 }}>
        <Box display="flex" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={2}>
          <Box>
            <Typography variant="h5" fontWeight="bold">All Customers - Outstanding Overview</Typography>
            <Typography variant="body2" color="text.secondary">
              Invoice date is the last allowed date. The next day is Overdue Day 1, followed by Day 2, Day 3, and so on.
            </Typography>
          </Box>
          <Button variant="contained" startIcon={<Visibility />} onClick={refreshAllOutstanding}>
            Show All Outstanding
          </Button>
        </Box>
        {showAllOutstanding && (
          <Box mt={3}>
            {savedReportView && (
              <Alert severity="info" sx={{ mb: 2 }}>
                Viewing a saved historical report as of {viewAsOfDate}. Choose Show All Outstanding to return to current balances.
              </Alert>
            )}
            <Grid container spacing={2} mb={2}>
              <Grid size={{ xs: 12, sm: 4 }}>
                <Paper variant="outlined" sx={{ p: 2 }}>
                  <Typography variant="caption" color="text.secondary">Total Pending</Typography>
                  <Typography variant="h5" fontWeight="bold" color="error.main">₹{money(allOutstandingTotal)}</Typography>
                </Paper>
              </Grid>
              <Grid size={{ xs: 12, sm: 4 }}>
                <Paper variant="outlined" sx={{ p: 2 }}>
                  <Typography variant="caption" color="text.secondary">Pending Bills</Typography>
                  <Typography variant="h5" fontWeight="bold">{allOutstandingRows.length}</Typography>
                </Paper>
              </Grid>
              <Grid size={{ xs: 12, sm: 4 }}>
                <Paper variant="outlined" sx={{ p: 2 }}>
                  <Typography variant="caption" color="text.secondary">Overdue Bills</Typography>
                  <Typography variant="h5" fontWeight="bold" color="error.main">{allOutstandingRows.filter(r => r.overdueDays > 0).length}</Typography>
                </Paper>
              </Grid>
            </Grid>
            <Box display="flex" gap={1.5} flexWrap="wrap" mb={2}>
              <TextField size="small" label="Search customer / invoice" value={outstandingSearch}
                onChange={e => setOutstandingSearch(e.target.value)} sx={{ minWidth: 260 }} />
              <Button variant="outlined" startIcon={<Save />} onClick={saveOutstandingReport} disabled={saving || !!savedReportView || !allOutstandingRows.length}>Save Report</Button>
              <Button variant="outlined" startIcon={<PictureAsPdfIcon />}
                onClick={() => exportOutstandingRowsPDF(filteredAllOutstanding, 'outstanding_report', viewAsOfDate)} disabled={!filteredAllOutstanding.length}>Export PDF</Button>
              <Button variant="outlined" color="success" startIcon={<TableChartIcon />}
                onClick={() => exportOutstandingRowsExcel(filteredAllOutstanding, 'outstanding_report', viewAsOfDate)} disabled={!filteredAllOutstanding.length}>Export Excel</Button>
              <Button variant="outlined" startIcon={<Print />}
                onClick={() => printOutstandingRows(filteredAllOutstanding, viewAsOfDate)} disabled={!filteredAllOutstanding.length}>Print</Button>
            </Box>
            <TableContainer component={Paper} variant="outlined">
              <Table size="small">
                <TableHead sx={{ bgcolor: '#f4f7fb' }}>
                  <TableRow>
                    {['Customer', 'Phone', 'Invoice No.', 'Invoice Date', 'Due Date', 'Invoice Amount', 'Paid', 'Pending', 'Overdue'].map(label =>
                      <TableCell key={label} sx={{ fontWeight: 'bold', whiteSpace: 'nowrap' }}>{label}</TableCell>
                    )}
                  </TableRow>
                </TableHead>
                <TableBody>
                  {filteredAllOutstanding.map(row => (
                    <TableRow key={row.invoiceId} hover>
                      <TableCell>{row.customerName}</TableCell>
                      <TableCell>{row.phone || '-'}</TableCell>
                      <TableCell>{row.invoiceNumber}</TableCell>
                      <TableCell>{row.invoiceDate || '-'}</TableCell>
                      <TableCell>{row.dueDate || '-'}</TableCell>
                      <TableCell align="right">{money(row.totalAmount)}</TableCell>
                      <TableCell align="right" sx={{ color: 'success.main' }}>{money(row.amountPaid)}</TableCell>
                      <TableCell align="right" sx={{ color: 'error.main', fontWeight: 'bold' }}>{money(row.remainingAmount)}</TableCell>
                      <TableCell><Chip size="small" color={row.overdueDays > 0 ? 'error' : 'success'}
                        label={row.overdueDays > 0 ? `Overdue Day ${row.overdueDays}` : 'Not overdue'} /></TableCell>
                    </TableRow>
                  ))}
                  {!filteredAllOutstanding.length && <TableRow><TableCell colSpan={9} align="center">No pending invoice balances found.</TableCell></TableRow>}
                  {!!filteredAllOutstanding.length && <TableRow sx={{ bgcolor: '#f8fafc' }}>
                    <TableCell colSpan={7} align="right" sx={{ fontWeight: 'bold' }}>TOTAL PENDING</TableCell>
                    <TableCell align="right" sx={{ fontWeight: 'bold', color: 'error.main' }}>
                      {money(filteredAllOutstanding.reduce((sum, row) => sum + row.remainingAmount, 0))}
                    </TableCell><TableCell />
                  </TableRow>}
                </TableBody>
              </Table>
            </TableContainer>
          </Box>
        )}

        {/* MANUAL CANCELLATIONS PANEL */}
        <Divider sx={{ my: 3 }} />
        <Box display="flex" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={2} mb={2}>
          <Box>
            <Typography variant="h6" fontWeight="bold" color="#e65100">
              <Warning sx={{ verticalAlign: 'middle', mr: 1 }} />
              Manual Cancellations (Excluded from Outstanding)
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Invoices with numbers matching these manual cancellations are automatically removed from all outstanding calculations.
              Total net refunds issued: <strong>₹{money(manualCancellationsTotalNetRefund)}</strong>.
            </Typography>
          </Box>
          <Chip
            color={manualCancellations.length ? 'warning' : 'default'}
            label={`${manualCancellations.length} record(s)`}
          />
        </Box>
        <TableContainer component={Paper} variant="outlined" sx={{ borderColor: '#ffcc80' }}>
          <Table size="small">
            <TableHead sx={{ bgcolor: '#fff3e0' }}>
              <TableRow>
                <TableCell sx={{ fontWeight: 'bold' }}>Invoice No.</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }}>Customer</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }}>Cancellation Date</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }} align="right">Original Amount (₹)</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }} align="right">Refund (₹)</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }} align="right">Charges (₹)</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }} align="right">Net Refund (₹)</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }}>Reason</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }}>Status</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {manualCancellations.map(mc => (
                <TableRow key={mc.id} hover>
                  <TableCell><Typography fontWeight={600}>{mc.invoiceNumber || '-'}</Typography></TableCell>
                  <TableCell>{mc.customerName || '-'}</TableCell>
                  <TableCell>{dateValue(mc.refundDate) || '-'}</TableCell>
                  <TableCell align="right">{money(mc.originalAmount)}</TableCell>
                  <TableCell align="right">{money(mc.refundAmount)}</TableCell>
                  <TableCell align="right">{money(mc.cancellationCharges)}</TableCell>
                  <TableCell align="right" sx={{ color: 'error.main', fontWeight: 'bold' }}>
                    {money(mc.netRefundAmount)}
                  </TableCell>
                  <TableCell>{mc.refundReason || '-'}</TableCell>
                  <TableCell>
                    <Chip size="small" color="warning" label="MANUAL" />
                  </TableCell>
                </TableRow>
              ))}
              {!manualCancellations.length && (
                <TableRow>
                  <TableCell colSpan={9} align="center" sx={{ py: 3, color: 'text.secondary' }}>
                    No manual cancellation records yet.
                  </TableCell>
                </TableRow>
              )}
              {!!manualCancellations.length && (
                <TableRow sx={{ bgcolor: '#fff8e1' }}>
                  <TableCell colSpan={6} align="right" sx={{ fontWeight: 'bold' }}>TOTAL NET REFUNDS</TableCell>
                  <TableCell align="right" sx={{ fontWeight: 'bold', color: 'error.main' }}>
                    ₹{money(manualCancellationsTotalNetRefund)}
                  </TableCell>
                  <TableCell colSpan={2} />
                </TableRow>
              )}
            </TableBody>
          </Table>
        </TableContainer>

        <Divider sx={{ my: 3 }} />
        <Typography variant="h6" fontWeight="bold" mb={1}>Saved Outstanding Reports</Typography>
        <TableContainer component={Paper} variant="outlined">
          <Table size="small">
            <TableHead sx={{ bgcolor: '#f4f7fb' }}>
              <TableRow>
                <TableCell>Saved Date</TableCell><TableCell>Report Name</TableCell>
                <TableCell align="right">Bills</TableCell><TableCell align="right">Total Outstanding (₹)</TableCell>
                <TableCell align="center">Options</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {savedReports.map(report => (
                <TableRow key={report.id}>
                  <TableCell>{dateValue(report.savedAt) || report.asOfDate || '-'}</TableCell>
                  <TableCell>{report.title || 'Outstanding Report'}</TableCell>
                  <TableCell align="right">{report.totalBills || report.rows?.length || 0}</TableCell>
                  <TableCell align="right">{money(report.totalOutstanding)}</TableCell>
                  <TableCell align="center">
                    <Button size="small" onClick={() => {
                      setSavedReportView({
                        rows: Array.isArray(report.rows) ? report.rows : [],
                        asOfDate: report.asOfDate || dateValue(report.savedAt) || today
                      });
                      setOutstandingSearch('');
                      setShowAllOutstanding(true);
                    }}>View</Button>
                    <Button size="small" onClick={() => exportOutstandingRowsPDF(report.rows || [], 'saved_outstanding', report.asOfDate || dateValue(report.savedAt) || today)}>PDF</Button>
                    <Button size="small" color="success" startIcon={<TableChartIcon />}
                      onClick={() => exportOutstandingRowsExcel(report.rows || [], 'saved_outstanding', report.asOfDate || dateValue(report.savedAt) || today)}
                      disabled={!report.rows?.length}>Excel</Button>
                    <Button size="small" onClick={() => printOutstandingRows(report.rows || [], report.asOfDate || dateValue(report.savedAt) || today)}>Print</Button>
                    <IconButton size="small" color="error" onClick={async () => {
                      if (!window.confirm('Delete this saved outstanding report?')) return;
                      await deleteDoc(doc(db, 'outstandingReports', report.id));
                    }}><Delete fontSize="small" /></IconButton>
                  </TableCell>
                </TableRow>
              ))}
              {!savedReports.length && <TableRow><TableCell colSpan={5} align="center">No saved reports yet.</TableCell></TableRow>}
            </TableBody>
          </Table>
        </TableContainer>
      </Paper>

      <Grid container spacing={2} sx={{ mb: 3 }}>
        <Grid size={{ xs: 12, md: 3 }}>
          <Paper elevation={0} sx={{ p: 2.5, border: '1px solid #e0e0e0', borderLeft: '5px solid #1976d2', borderRadius: 2 }}>
            <Typography variant="caption" color="text.secondary" fontWeight="bold">Total Invoiced</Typography>
            <Typography variant="h5" fontWeight={800}>₹{money(summary.total)}</Typography>
          </Paper>
        </Grid>
        <Grid size={{ xs: 12, md: 3 }}>
          <Paper elevation={0} sx={{ p: 2.5, border: '1px solid #e0e0e0', borderLeft: '5px solid #2e7d32', borderRadius: 2 }}>
            <Typography variant="caption" color="text.secondary" fontWeight="bold">Total Paid</Typography>
            <Typography variant="h5" fontWeight={800} color="success.main">₹{money(summary.paid)}</Typography>
          </Paper>
        </Grid>
        <Grid size={{ xs: 12, md: 3 }}>
          <Paper elevation={0} sx={{ p: 2.5, border: '1px solid #e0e0e0', borderLeft: '5px solid #d32f2f', borderRadius: 2 }}>
            <Typography variant="caption" color="text.secondary" fontWeight="bold">Total Outstanding</Typography>
            <Typography variant="h5" fontWeight={800} color="error.main">₹{money(summary.remaining)}</Typography>
          </Paper>
        </Grid>
        <Grid size={{ xs: 12, md: 3 }}>
          <Paper elevation={0} sx={{ p: 2.5, border: '1px solid #e0e0e0', borderLeft: '5px solid #e65100', borderRadius: 2 }}>
            <Typography variant="caption" color="text.secondary" fontWeight="bold">Manually Cancelled</Typography>
            <Typography variant="h5" fontWeight={800} color="#e65100">₹{money(manualCancellationsTotalNetRefund)}</Typography>
            <Typography variant="caption" color="text.secondary">{manualCancellations.length} record(s)</Typography>
          </Paper>
        </Grid>
      </Grid>

      <Paper elevation={0} sx={{ p: { xs: 2, md: 3 }, border: '1px solid #e0e0e0', borderRadius: 3 }}>
        <Box display="flex" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={2} mb={2}>
          <Box display="flex" alignItems="center" gap={1.5}>
            <Avatar sx={{ bgcolor: '#2e7d32' }}><AccountBalanceWallet /></Avatar>
            <Box>
              <Typography variant="h5" fontWeight="bold">Outstanding Records</Typography>
              <Typography variant="body2" color="text.secondary">Only unpaid invoice balances. Received cash is shown as paid credit; fully paid bills are excluded.</Typography>
            </Box>
          </Box>
          <Box display="flex" alignItems="center" gap={1.5} flexWrap="wrap">
            <Button variant="outlined" startIcon={<PictureAsPdfIcon />} onClick={generatePDF} sx={{ textTransform: 'none' }}>
              Export PDF
            </Button>
            <Button variant="outlined" color="success" startIcon={<TableChartIcon />} onClick={generateExcel}
              disabled={loading} sx={{ textTransform: 'none' }}>
              Export Excel
            </Button>
          </Box>
        </Box>
        <TableContainer>
          <Table size="small">
            <TableHead sx={{ bgcolor: '#f4f7fb' }}>
              <TableRow>
                <TableCell sx={{ fontWeight: 'bold' }}>Customer</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }}>Invoice</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }} align="right">Bill Amount (₹)</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }} align="right">Paid (₹)</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }} align="right">Remaining (₹)</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }}>Invoice Date</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }} align="center">Actions</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {liveOutstandingRows.map(row => {
                const record = outstandingRecordsByInvoice.get(row.invoiceId);
                const hasReceiptPayment = (receiptCredits.get(row.invoiceId) || 0) > 0.009;
                return (
                  <TableRow key={row.invoiceId} hover>
                    <TableCell>{row.customerName}</TableCell>
                    <TableCell>
                      <Typography fontWeight={600}>{row.invoiceNumber}</Typography>
                    </TableCell>
                    <TableCell align="right">{money(row.totalAmount)}</TableCell>
                    <TableCell align="right" sx={{ color: 'success.main' }}>{money(row.amountPaid)}</TableCell>
                    <TableCell align="right" sx={{ color: 'error.main', fontWeight: 'bold' }}>{money(row.remainingAmount)}</TableCell>
                    <TableCell>{row.invoiceDate || '-'}</TableCell>
                    <TableCell align="center">
                      {hasReceiptPayment ? (
                        <Typography variant="caption" color="text.secondary">Manage receipt</Typography>
                      ) : record ? (
                        <IconButton
                          size="small"
                          color="error"
                          disabled={saving}
                          onClick={() => {
                            setOutstandingToDelete(record);
                            setDeleteDialogOpen(true);
                          }}
                        >
                          <Delete fontSize="small" />
                        </IconButton>
                      ) : (
                        <Typography variant="caption" color="text.secondary">—</Typography>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
              {!liveOutstandingRows.length && (
                <TableRow>
                  <TableCell colSpan={7} align="center" sx={{ py: 3 }}>
                    No unpaid outstanding bills found.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </TableContainer>
      </Paper>

      <Dialog open={deleteDialogOpen} onClose={() => setDeleteDialogOpen(false)}>
        <DialogTitle>Confirm Delete</DialogTitle>
        <DialogContent>
          <Typography>
            Are you sure you want to delete this outstanding payment record? The related invoice
            status will be reset to <strong>active</strong>.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => { setDeleteDialogOpen(false); setOutstandingToDelete(null); }}>Cancel</Button>
          <Button onClick={confirmDelete} color="error" variant="contained" disabled={saving}>
            {saving ? 'Deleting...' : 'Delete'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default Outstanding;