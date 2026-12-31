// src/pages/Receipt.js — Themed UI + QR & Print + Date Range Filter
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { addDoc, collection, getDocs, getDocsFromServer, doc, query, where, writeBatch } from 'firebase/firestore';
import { db } from '../config/firebase';
import { uploadInvoice } from '../cloudinaryUpload';
import { useReactToPrint } from 'react-to-print';
import { format } from 'date-fns';
import { jsPDF } from 'jspdf';
import {
  TextField, Button, Box, Table, TableBody,
  TableCell, TableContainer, TableHead, TableRow, Paper, FormControl,
  Select, MenuItem, IconButton, Alert, CircularProgress,
  Dialog, DialogTitle, DialogContent, DialogActions,
  Typography, Grid, Avatar, Divider, Tooltip, Autocomplete
} from '@mui/material';
import {
  PictureAsPdf as PictureAsPdfIcon,
  Edit, Delete, Receipt as ReceiptIcon,
  Person, CalendarToday, AttachMoney, Payment, AccountBalance,
  Add, Clear, Print, CloudUpload, Download
} from '@mui/icons-material';

// ──────────────────────────── Helpers ────────────────────────────
function numberToWords(num) {
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
  const teens = ['Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', 'Ten', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  function convertLessThanOneThousand(n) {
    if (n === 0) return '';
    if (n < 10) return ones[n];
    if (n < 20) return teens[n - 10];
    if (n < 100) return tens[Math.floor(n / 10)] + (n % 10 !== 0 ? ' ' + ones[n % 10] : '');
    return ones[Math.floor(n / 100)] + ' Hundred' + (n % 100 !== 0 ? ' and ' + convertLessThanOneThousand(n % 100) : '');
  }

  if (num === 0) return 'Zero Rupees';
  let rupees = Math.floor(num);
  let paise = Math.round((num - rupees) * 100);
  let words = '';

  if (rupees > 0) {
    if (rupees >= 10000000) { words += convertLessThanOneThousand(Math.floor(rupees / 10000000)) + ' Crore '; rupees %= 10000000; }
    if (rupees >= 100000) { words += convertLessThanOneThousand(Math.floor(rupees / 100000)) + ' Lakh '; rupees %= 100000; }
    if (rupees >= 1000) { words += convertLessThanOneThousand(Math.floor(rupees / 1000)) + ' Thousand '; rupees %= 1000; }
    if (rupees > 0) { words += convertLessThanOneThousand(rupees) + ' '; }
    words += 'Rupees';
  }
  if (paise > 0) { if (words !== '') words += ' and '; words += convertLessThanOneThousand(paise) + ' Paise'; }
  return words;
}

// Match Outstanding.js: amountPaid is cumulative, not an extra payment.
const amountValue = value => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.round(n * 100) / 100) : 0;
};
const money = value => amountValue(value).toFixed(2);
const dateValue = value => {
  if (!value) return '';
  if (typeof value === 'string') return value.slice(0, 10);
  if (typeof value.toDate === 'function') return format(value.toDate(), 'yyyy-MM-dd');
  if (value instanceof Date && !Number.isNaN(value.getTime())) return format(value, 'yyyy-MM-dd');
  if (typeof value.seconds === 'number') return format(new Date(value.seconds * 1000), 'yyyy-MM-dd');
  return '';
};
const normalizeInvoiceNo = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const allocationList = receipt => Array.isArray(receipt?.allocations) && receipt.allocations.length
  ? receipt.allocations
  : (Array.isArray(receipt?.billAllocations) ? receipt.billAllocations : []);
const allocationAmount = a => amountValue(a.amount ?? a.allocatedAmount ?? a.paidAmount ?? a.receivedAmount);
const allocationInvoiceNo = a => String(a.invoiceNumber || a.invoiceNo || a.billNumber || a.ref || '');

// Use an invoice ID first; legacy invoice-number references must be unique.
const resolveInvoice = (a, invoices) => {
  const id = String(a.invoiceId || a.billId || '');
  const exact = id && invoices.find(inv => inv.id === id);
  if (exact) return exact;
  const number = allocationInvoiceNo(a);
  const matches = number ? invoices.filter(inv => String(inv.invoiceNumber || '') === number) : [];
  return matches.length === 1 ? matches[0] : undefined;
};

const groupAllocations = (receipt, invoices, strict = false) => {
  const map = new Map();
  allocationList(receipt).forEach(a => {
    if (allocationAmount(a) <= 0) return;
    const inv = resolveInvoice(a, invoices);
    if (!inv) {
      if (strict) throw new Error('An existing receipt allocation cannot be matched to its invoice. Reconcile that receipt before changing it.');
      return;
    }
    const prior = map.get(inv.id);
    map.set(inv.id, {
      ...a,
      invoiceId: inv.id,
      invoiceNumber: inv.invoiceNumber || inv.id,
      amount: amountValue((prior?.amount || 0) + allocationAmount(a)),
      outstandingSynced: a.outstandingSynced === true && (!prior || prior.outstandingSynced === true)
    });
  });
  return map;
};

const buildBalanceRows = (invoices, records, receiptList, cancellations, editingId) => {
  const cancelled = new Set(cancellations.filter(c => c.status === 'completed_manual')
    .map(c => normalizeInvoiceNo(c.invoiceNumber)).filter(Boolean));
  const latest = new Map();
  [...records].sort((a, b) => dateValue(a.date).localeCompare(dateValue(b.date)))
    .forEach(r => latest.set(r.invoiceId, r));

  const old = groupAllocations(receiptList.find(r => r.id === editingId), invoices, true);
  const otherPaid = new Map();
  receiptList.filter(r => r.id !== editingId).forEach(r => {
    groupAllocations(r, invoices).forEach((a, invoiceId) =>
      otherPaid.set(invoiceId, amountValue((otherPaid.get(invoiceId) || 0) + a.amount)));
  });

  return invoices.map(inv => {
    const total = amountValue(inv.totalAmount ?? inv.ticketPrice ?? 0);
    const advance = amountValue(inv.advanceAmount);
    const invoicePaid = amountValue(inv.paidAmount ?? inv.amountPaid ?? inv.receivedAmount ?? inv.totalPaid);
    const record = latest.get(inv.id);
    const outstandingPaid = amountValue(record?.amountPaid);
    const other = otherPaid.get(inv.id) || 0;
    const previous = old.get(inv.id);
    const oldAmount = previous?.amount || 0;
    const basePaid = Math.min(total, Math.max(invoicePaid, advance + other));
    const currentPaid = Math.min(total, Math.max(outstandingPaid, invoicePaid, advance + other + oldAmount));
    const paidWithoutOld = Math.min(total, Math.max(outstandingPaid, invoicePaid, advance + other));
    // A saved cumulative record may already include the old receipt.
    // For synchronized allocations remove it exactly once, subject to other known credit.
    // For older ambiguous records do not guess how much manual credit to reverse.
    const naturallyReversible = Math.abs(currentPaid - paidWithoutOld - oldAmount) < 0.005;
    const syncedReversible = previous?.outstandingSynced && record &&
      outstandingPaid + 0.005 >= oldAmount &&
      currentPaid - oldAmount + 0.005 >= basePaid &&
      Math.abs(outstandingPaid - currentPaid) < 0.005;
    const isCancelled = inv.status === 'cancelled' || cancelled.has(normalizeInvoiceNo(inv.invoiceNumber));
    const locked = oldAmount > 0 && (isCancelled || (!naturallyReversible && !syncedReversible));
    const paid = amountValue(oldAmount > 0 && !locked
      ? (syncedReversible ? Math.max(basePaid, currentPaid - oldAmount) : paidWithoutOld)
      : currentPaid);
    const outstanding = amountValue(total - paid);
    return {
      id: inv.id, customerId: inv.customerId, invoiceNumber: inv.invoiceNumber || inv.id,
      date: dateValue(inv.date || inv.invoiceDate || inv.createdAt),
      dueDate: dateValue(inv.dueDate || inv.date || inv.invoiceDate || inv.createdAt),
      total, paid, currentPaid: amountValue(currentPaid), outstanding,
      oldAmount, previous, record, locked, isCancelled,
      maxAllocation: locked ? oldAmount : outstanding,
      status: inv.status
    };
  });
};

// Cash is money already received. Apply it against this customer's open bills
// (oldest first), rather than leaving an avoidable unallocated payment.
const isCashMode = mode => String(mode || '').trim().toLowerCase() === 'cash';
const canAllocateCash = (row, receiptDate) => !row.isCancelled && !row.locked &&
  row.outstanding > 0.009 && (!row.date || row.date <= receiptDate);

const fillCashAllocations = (invoices, existingRows, receiptAmount, receiptDate) => {
  const next = { ...existingRows };
  let remaining = amountValue(receiptAmount - Object.values(next)
    .reduce((sum, entry) => sum + amountValue(entry.amount), 0));
  const sorted = [...invoices].sort((a, b) =>
    (a.date || '9999-12-31').localeCompare(b.date || '9999-12-31') ||
    String(a.invoiceNumber).localeCompare(String(b.invoiceNumber)) ||
    String(a.id).localeCompare(String(b.id)));
  for (const row of sorted) {
    if (remaining <= 0.009) break;
    if (!canAllocateCash(row, receiptDate)) continue;
    const current = amountValue(next[row.id]?.amount);
    const unusedDue = amountValue(row.outstanding - current);
    const allocate = Math.min(remaining, unusedDue);
    if (allocate <= 0.009) continue;
    next[row.id] = {
      ...(next[row.id] || {}),
      amount: money(current + allocate),
      date: next[row.id]?.date || receiptDate,
      reference: next[row.id]?.reference || row.invoiceNumber
    };
    remaining = amountValue(remaining - allocate);
  }
  return next;
};

// A new cash receipt must apply all available cash (up to the unpaid bills).
// Genuine excess can remain unallocated as a customer credit.
const hasUnallocatedCashForDueBills = (invoices, draftRows, receiptAmount, receiptDate) => {
  const allocated = Object.values(draftRows).reduce((sum, entry) => sum + amountValue(entry.amount), 0);
  const unusedCash = amountValue(receiptAmount - allocated);
  return unusedCash > 0.009 && invoices.some(row => canAllocateCash(row, receiptDate) &&
    amountValue(row.outstanding - amountValue(draftRows[row.id]?.amount)) > 0.009);
};

// Sync only the delta of this receipt. Never add the outstanding aggregate to
// receipt totals: both may describe the same earlier payments.
const planOutstandingChanges = (rows, allocations) => {
  const byId = new Map(allocations.map(a => [a.invoiceId, a]));
  for (const a of allocations) {
    if (!rows.some(r => r.id === a.invoiceId)) throw new Error('Invoice not found. Reload the bill adjustments.');
  }
  const changes = [];
  for (const row of rows) {
    const a = byId.get(row.id);
    const nextAmount = a ? allocationAmount(a) : 0;
    if (Math.abs(nextAmount - row.oldAmount) < 0.005) {
      if (a && row.previous) {
        for (const key of ['billAmount', 'previousCredit', 'outstandingBefore', 'remainingAmount']) {
          if (row.previous[key] !== undefined) a[key] = row.previous[key];
        }
        a.outstandingSynced = row.previous.outstandingSynced === true;
      }
      continue;
    }
    if (row.locked || row.isCancelled) {
      throw new Error('Invoice ' + row.invoiceNumber + ' has a cancelled or ambiguous historical adjustment. Reconcile it in Outstanding before changing this allocation.');
    }
    if (nextAmount - row.outstanding > 0.005) {
      throw new Error('Allocation for invoice ' + row.invoiceNumber + ' exceeds its current outstanding balance of ₹' + money(row.outstanding) + '. Reload and review the amounts.');
    }
    const newPaid = amountValue(row.paid + nextAmount);
    const remaining = amountValue(row.total - newPaid);
    if (a) Object.assign(a, {
      outstandingSynced: true,
      billAmount: money(row.total),
      previousCredit: money(row.paid),
      outstandingBefore: money(row.outstanding),
      remainingAmount: money(remaining)
    });
    changes.push({ row, newPaid, remaining, allocation: a });
  }
  return changes;
};

// ──────────────────────────── Printable Receipt ────────────────────────────
const PrintableReceipt = React.forwardRef(({ receipt }, ref) => {
  if (!receipt) return null;

  return (
    <div
      id="printable-receipt"
      ref={ref}
      style={{
        padding: '20px', fontFamily: 'Arial', width: '190mm',
        boxSizing: 'border-box', margin: '0 auto', backgroundColor: 'white', color: '#000'
      }}
    >
      {/* Header with Logo */}
      <div style={{ position: 'relative', minHeight: '80px' }}>
        <img src="/logo.jpg" alt="Logo" style={{ position: 'absolute', top: 0, right: 0, height: '70px', objectFit: 'contain' }} />
        <h2 style={{ textAlign: 'center', marginBottom: '5px', paddingTop: '10px' }}>TRAVELWINGS</h2>
        <div style={{ textAlign: 'center', marginTop: '0', color: '#555', fontSize: '10px', lineHeight: 1.45 }}>
          <div><strong>H.O:</strong> FF8, First Floor, Parsan Samruthi Mahal, Opp. Fathima College, MADURAI - 18.</div>
          <div><strong>B.O:</strong> 40, Vinayagar Koil St., Vinayagapuram, Opp. Lakshmi Narasimmar Temple, RED HILLS, CHENNAI - 600 099.</div>
          <div>Email: twlixm2@gmail.com | Phone: 7200266119</div>
        </div>
      </div>

      <div style={{ textAlign: 'center', margin: '20px 0', borderBottom: '1px solid #eee', paddingBottom: '10px' }}>
        <h3 style={{ margin: '5px 0' }}>RECEIPT</h3>
      </div>

      <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '20px' }}>
        <tbody>
          <tr>
            <td style={{ padding: '8px 10px', fontWeight: 'bold', width: '150px' }}>Receipt No:</td>
            <td style={{ padding: '8px 10px' }}>{receipt.receiptNo}</td>
          </tr>
          <tr>
            <td style={{ padding: '8px 10px', fontWeight: 'bold' }}>Date:</td>
            <td style={{ padding: '8px 10px' }}>{receipt.date}</td>
          </tr>
        </tbody>
      </table>

      <div style={{ margin: '15px 0' }}>
        <p style={{ fontWeight: 'bold', marginBottom: '5px' }}>Received Thanks TO:</p>
        <p style={{ fontWeight: 'bold', fontSize: '1.1em' }}>{receipt.customerName}</p>
      </div>

      <table style={{ width: '100%', borderCollapse: 'collapse', margin: '20px 0', border: '1px solid #ddd' }}>
        <thead>
          <tr style={{ backgroundColor: '#f5f5f5' }}>
            <th style={{ padding: '10px', textAlign: 'left', border: '1px solid #ddd' }}>Description</th>
            <th style={{ padding: '10px', textAlign: 'right', border: '1px solid #ddd' }}>Amount (₹)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style={{ padding: '10px', border: '1px solid #ddd' }}>
               Received via {receipt.paymentMode}
              {receipt.paymentName ? ` (Ref: ${receipt.paymentName})` : ''}
              {receipt.accountNumber ? ` [A/C: ****${receipt.accountNumber.slice(-4)}]` : ''}
            </td>
            <td style={{ padding: '10px', textAlign: 'right', border: '1px solid #ddd' }}>
              {parseFloat(receipt.amount || 0).toFixed(2)}
            </td>
          </tr>
        </tbody>
        <tfoot>
          <tr>
            <td style={{ padding: '10px', textAlign: 'right', fontWeight: 'bold', border: '1px solid #ddd' }}>Total:</td>
            <td style={{ padding: '10px', textAlign: 'right', fontWeight: 'bold', border: '1px solid #ddd' }}>
              ₹{parseFloat(receipt.amount || 0).toFixed(2)}
            </td>
          </tr>
        </tfoot>
      </table>

      {allocationList(receipt).length > 0 && (
        <div style={{ margin: '15px 0' }}>
          <p style={{ fontWeight: 'bold' }}>Bill-wise Outstanding Adjustments</p>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
            <thead><tr style={{ background: '#f5f5f5' }}>
              {['Invoice / Ref.', 'Previous credit (₹)', 'Adjusted (₹)', 'Balance (₹)'].map(label =>
                <th key={label} style={{ padding: '6px', border: '1px solid #ddd' }}>{label}</th>)}
            </tr></thead>
            <tbody>
              {allocationList(receipt).map((a, index) => (
                <tr key={index}>
                  <td style={{ padding: '6px', border: '1px solid #ddd' }}>{allocationInvoiceNo(a) || a.invoiceId || '-'}</td>
                  <td style={{ padding: '6px', textAlign: 'right', border: '1px solid #ddd' }}>{a.previousCredit == null ? '-' : money(a.previousCredit)}</td>
                  <td style={{ padding: '6px', textAlign: 'right', border: '1px solid #ddd' }}>{money(allocationAmount(a))}</td>
                  <td style={{ padding: '6px', textAlign: 'right', border: '1px solid #ddd' }}>{a.remainingAmount == null ? '-' : money(a.remainingAmount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p style={{ fontSize: '12px', textAlign: 'right' }}>
            Allocated: ₹{money(allocationList(receipt).reduce((sum, a) => sum + allocationAmount(a), 0))}
            {' | '}Unallocated: ₹{money(amountValue(receipt.amount) - allocationList(receipt).reduce((sum, a) => sum + allocationAmount(a), 0))}
          </p>
        </div>
      )}

      <div style={{ margin: '20px 0' }}>
        <p><strong>Amount in Words:</strong> {numberToWords(parseFloat(receipt.amount || 0))}</p>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginTop: '30px' }}>

        {/* Bank Details */}
        <div style={{ fontSize: '12px', flex: 1 }}>
          <p style={{ fontStyle: 'italic', marginBottom: '8px' }}>
            *(Bank Transfer Subject to Realisation)*
          </p>
          <table style={{ fontSize: '12px', borderCollapse: 'collapse' }}>
            <tbody>
              <tr><td style={{ padding: '2px 8px 2px 0' }}><strong>AC No</strong></td><td style={{ padding: '2px 0' }}>: 42719516722</td></tr>
              <tr><td style={{ padding: '2px 8px 2px 0' }}><strong>AC Name</strong></td><td style={{ padding: '2px 0' }}>: Travel wings</td></tr>
              <tr><td style={{ padding: '2px 8px 2px 0' }}><strong>Bank</strong></td><td style={{ padding: '2px 0' }}>: SBI Bank</td></tr>
              <tr><td style={{ padding: '2px 8px 2px 0' }}><strong>Branch</strong></td><td style={{ padding: '2px 0' }}>: Andalpuram</td></tr>
              <tr><td style={{ padding: '2px 8px 2px 0' }}><strong>City</strong></td><td style={{ padding: '2px 0' }}>: Madurai</td></tr>
              <tr><td style={{ padding: '2px 8px 2px 0' }}><strong>IFS Code</strong></td><td style={{ padding: '2px 0' }}>: SBIN 0018158</td></tr>
              <tr><td style={{ padding: '2px 8px 2px 0' }}><strong>GPAY No</strong></td><td style={{ padding: '2px 0' }}>: 7200266119</td></tr>
            </tbody>
          </table>
        </div>

        {/* QR Code */}
        <div style={{ textAlign: 'center', flex: 1 }}>
          <p style={{ fontSize: '12px', marginBottom: '8px' }}><strong>Scan to pay via UPI</strong></p>
          <img src="/QR.jpeg" alt="UPI QR" style={{ width: '100px', height: '100px', border: '1px solid #ccc', padding: '5px', borderRadius: '8px' }} />
        </div>

        {/* Signature */}
        <div style={{ textAlign: 'right', flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
          <p style={{ margin: 0 }}>For "TRAVELWINGS"</p>
          <img src="/signature.png" alt="Signature" style={{ height: '60px', objectFit: 'contain', margin: '10px 0' }} />
          <p style={{ margin: 0 }}>Authorised Signatory</p>
        </div>
      </div>
    </div>
  );
});

// ──────────────────────────── Main Component ────────────────────────────
const Receipt = () => {
  const [customers, setCustomers] = useState([]);
  const [receipts, setReceipts] = useState([]);
  const [banks, setBanks] = useState([]);
  const [selectedCustomer, setSelectedCustomer] = useState(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [receiptToDelete, setReceiptToDelete] = useState(null);
  const [historySearch, setHistorySearch] = useState('');
  const [dateFrom, setDateFrom] = useState(''); // NEW
  const [dateTo, setDateTo] = useState('');     // NEW
  const [adjustmentOpen, setAdjustmentOpen] = useState(false);
  const [adjustmentInvoices, setAdjustmentInvoices] = useState([]);
  const [adjustmentRows, setAdjustmentRows] = useState({});
  const [adjustmentSearch, setAdjustmentSearch] = useState('');
  const [cashAutoAllocate, setCashAutoAllocate] = useState(false);
  const [savingReceipt, setSavingReceipt] = useState(false);
  const [adjustmentError, setAdjustmentError] = useState('');
  const [isUploadingDocument, setIsUploadingDocument] = useState(false);

  // Print State
  const [printReceipt, setPrintReceipt] = useState(null);
  const [isPrinting, setIsPrinting] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const printTimeoutRef = useRef(null);

  // Base64 states for PDF generation
  const [logoBase64, setLogoBase64] = useState(null);
  const [qrBase64, setQrBase64] = useState(null);
  const [signatureBase64, setSignatureBase64] = useState(null);

  // Quick-add Customer
  const [customerDialogOpen, setCustomerDialogOpen] = useState(false);
  const [newCustomer, setNewCustomer] = useState({ name: '', phone: '', email: '' });

  const receiptRef = useRef();

  const [formData, setFormData] = useState({
    customerId: '', amount: '', date: format(new Date(), 'yyyy-MM-dd'),
    receiptNo: '', paymentMode: 'Cash', paymentName: '',
    bankId: '', bankName: '', accountNumber: '',
    docName: '', docUrl: '', docPublicId: '', docResourceType: ''
  });

  const customersCollectionRef = collection(db, 'customers');
  const receiptsCollectionRef = collection(db, 'receipts');
  const ledgerCollectionRef = collection(db, 'accountLedger');

  // Load images for PDF safely
  useEffect(() => {
    const loadImage = async (path, setter) => {
      try {
        const res = await fetch(path);
        if (!res.ok) throw new Error(`HTTP error! status: ${res.status}`);
        const blob = await res.blob();
        if (!blob.type.startsWith('image/')) throw new Error('File is not an image');

        const reader = new FileReader();
        reader.onloadend = () => setter(reader.result);
        reader.readAsDataURL(blob);
      } catch (err) {
        console.warn(`Failed to load image for PDF: ${path}`, err.message);
      }
    };
    loadImage('/logo.jpg', setLogoBase64);
    loadImage('/QR.jpeg', setQrBase64);
    loadImage('/signature.png', setSignatureBase64);
  }, []);

  const generateReceiptNo = (list = receipts) => {
    if (list.length === 0) return '1';
    let max = 0;
    list.forEach(r => {
      const digits = String(r.receiptNo).replace(/\D/g, '');
      if (digits) max = Math.max(max, parseInt(digits, 10));
    });
    return (max + 1).toString();
  };

  useEffect(() => {
    const fetchData = async () => {
      try {
        setLoading(true);
        const [customersData, receiptsData, banksData] = await Promise.all([
          getDocs(customersCollectionRef),
          getDocs(receiptsCollectionRef),
          getDocs(collection(db, 'banks'))
        ]);

        setCustomers(customersData.docs.map(doc => ({ ...doc.data(), id: doc.id })));
        setBanks(banksData.docs.map(doc => ({ id: doc.id, ...doc.data() })));

        const sorted = receiptsData.docs.map(doc => ({
          ...doc.data(), id: doc.id, amount: parseFloat(doc.data().amount) || 0
        })).sort((a, b) => (parseInt(b.receiptNo) || 0) - (parseInt(a.receiptNo) || 0));

        setReceipts(sorted);
        setFormData(prev => ({ ...prev, receiptNo: generateReceiptNo(sorted) }));
      } catch (err) {
        setError('Failed to load data.');
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, []);

  const handleCustomerSelect = (value) => {
    setAdjustmentInvoices([]);
    setAdjustmentRows({});
    setSelectedCustomer(value || null);
    setFormData(prev => ({ ...prev, customerId: value?.id || '' }));
  };

  const handleChange = (e) => {
    const { name, value } = e.target;

    if (name === 'paymentMode') {
      const selectedBank = !isCashMode(value) && banks.find(b => b.bankName === value);

      if (selectedBank) {
        setFormData(prev => ({
          ...prev,
          paymentMode: value,
          bankId: selectedBank.id,
          bankName: selectedBank.bankName,
          accountNumber: selectedBank.accountNumber
        }));
      } else {
        setFormData(prev => ({
          ...prev,
          paymentMode: value,
          paymentName: isCashMode(value) ? '' : prev.paymentName,
          bankId: '',
          bankName: '',
          accountNumber: ''
        }));
      }
    } else {
      setFormData(prev => ({ ...prev, [name]: value }));
    }
  };

  const resetForm = (list = receipts) => {
    setFormData({
      customerId: '', amount: '', date: format(new Date(), 'yyyy-MM-dd'),
      receiptNo: generateReceiptNo(list), paymentMode: 'Cash', paymentName: '',
      bankId: '', bankName: '', accountNumber: '',
      docName: '', docUrl: '', docPublicId: '', docResourceType: ''
    });
    setSelectedCustomer(null);
    setEditingId(null);
    setAdjustmentInvoices([]);
    setAdjustmentRows({});
    setCashAutoAllocate(false);
    setAdjustmentError('');
    setError(null);
  };

  const handleDocUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const allowedTypes = ['application/pdf', 'image/jpeg', 'image/png'];
    if (!allowedTypes.includes(file.type)) {
      setError({ message: 'Only PDF, JPG and PNG files are allowed.', severity: 'error' });
      e.target.value = '';
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError({ message: 'File size exceeds 10 MB. Please choose a smaller file.', severity: 'error' });
      e.target.value = '';
      return;
    }

    setIsUploadingDocument(true);
    setError(null);
    try {
      const result = await uploadInvoice(file);
      if (!result?.secure_url || !result?.public_id) {
        throw new Error('Cloudinary did not return a valid file URL.');
      }
      setFormData(prev => ({
        ...prev,
        docName: file.name,
        docUrl: result.secure_url,
        docPublicId: result.public_id,
        docResourceType: result.resource_type || (file.type === 'application/pdf' ? 'raw' : 'image')
      }));
      setError({ message: 'Receipt attachment uploaded successfully!', severity: 'success' });
    } catch (err) {
      console.error('Receipt document upload failed:', err);
      setError({ message: err.message || 'Failed to upload receipt attachment.', severity: 'error' });
    } finally {
      setIsUploadingDocument(false);
      e.target.value = '';
    }
  };

  const downloadDocument = (docUrl, docName, legacyDocData) => {
    const url = docUrl || legacyDocData;
    if (!url) return;
    const link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.download = docName || 'Receipt-Document';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleSaveNewCustomer = async () => {
    if (!newCustomer.name.trim()) return;
    try {
      const docRef = await addDoc(customersCollectionRef, {
        name: newCustomer.name.trim(),
        phone: newCustomer.phone.trim(),
        email: newCustomer.email.trim(),
        isActive: true,
        createdAt: new Date().toISOString()
      });
      const created = {
        id: docRef.id,
        name: newCustomer.name.trim(),
        phone: newCustomer.phone.trim(),
        email: newCustomer.email.trim(),
        isActive: true
      };
      setCustomers(prev => [...prev, created]);
      handleCustomerSelect(created);
      setNewCustomer({ name: '', phone: '', email: '' });
      setCustomerDialogOpen(false);
      setError({ message: 'Customer added successfully!', severity: 'success' });
    } catch (err) {
      console.error('Add customer failed:', err);
      setError('Failed to add customer. Please try again.');
    }
  };

  const loadAdjustmentData = async (customerId, receiptId) => {
    // Read current server balances, not stale copies from the receipt page.
    const [invoiceSnap, receiptSnap, outstandingSnap, cancellationSnap] = await Promise.all([
      getDocsFromServer(query(collection(db, 'invoices'), where('customerId', '==', customerId))),
      getDocsFromServer(query(collection(db, 'receipts'), where('customerId', '==', customerId))),
      getDocsFromServer(collection(db, 'outstandings')),
      getDocsFromServer(collection(db, 'cancellations'))
    ]);
    const toRows = snap => snap.docs.map(d => ({ ...d.data(), id: d.id }));
    const customerReceipts = toRows(receiptSnap);
    if (receiptId && !customerReceipts.some(r => r.id === receiptId)) {
      throw new Error('The receipt or its customer has changed. Reload the page before editing.');
    }
    return buildBalanceRows(toRows(invoiceSnap), toRows(outstandingSnap),
      customerReceipts, toRows(cancellationSnap), receiptId);
  };

  const writeOutstandingChanges = (batch, changes, customerName, paymentDate, now) => {
    changes.forEach(({ row, newPaid, remaining, allocation }) => {
      const previousDate = dateValue(row.record?.date);
      const adjustmentDate = allocation?.date || paymentDate;
      const data = {
        customerId: row.customerId,
        customerName,
        invoiceId: row.id,
        totalAmount: row.total,
        amountPaid: newPaid,
        remainingAmount: remaining,
        // Retain the newest payment date when a receipt is backdated.
        date: previousDate > adjustmentDate ? previousDate : adjustmentDate,
        updatedAt: now
      };
      const outstandingRef = row.record
        ? doc(db, 'outstandings', row.record.id)
        : doc(collection(db, 'outstandings'));
      if (row.record) batch.update(outstandingRef, data);
      else batch.set(outstandingRef, data);
      batch.update(doc(db, 'invoices', row.id), {
        status: remaining <= 0.009 ? 'paid' : (newPaid > 0.009 ? 'partially_paid' : 'active')
      });
    });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (loading || savingReceipt) return;
    setError(null);
    setAdjustmentError('');
    setLoading(true);
    try {
      if (!formData.customerId || !formData.amount || !formData.date) throw new Error('Please fill all required fields');
      const amount = Number(formData.amount);
      if (!Number.isFinite(amount) || amount <= 0 || Math.abs(amount - amountValue(amount)) > 0.000001) {
        throw new Error('Enter a positive receipt amount with no more than two decimal places.');
      }

      const rows = await loadAdjustmentData(formData.customerId, editingId);
      const invoices = rows.filter(inv => (!inv.isCancelled && inv.outstanding > 0.009) || inv.oldAmount > 0)
        .sort((a, b) => a.date.localeCompare(b.date));
      const oldRows = {};
      invoices.filter(inv => inv.oldAmount > 0).forEach(inv => {
        oldRows[inv.id] = { amount: money(inv.oldAmount), date: dateValue(inv.previous.date) || formData.date, reference: inv.previous.reference || inv.invoiceNumber };
      });
      const previousReceipt = receipts.find(r => r.id === editingId);
      const autoCash = isCashMode(formData.paymentMode) &&
        (!editingId || previousReceipt?.cashAllocationPolicy === 'invoice_credit_v1');
      // Do not silently reapply an older cash receipt: its payment may already
      // be present in a manually saved Outstanding adjustment.
      setCashAutoAllocate(autoCash);
      setAdjustmentInvoices(invoices);
      setAdjustmentRows(autoCash ? fillCashAllocations(invoices, oldRows, amount, formData.date) : oldRows);
      setAdjustmentSearch('');
      setAdjustmentOpen(true);
    } catch (err) {
      setError(err.message || 'Unable to load customer invoices for adjustment.');
    } finally {
      setLoading(false);
    }
  };

  const changeAllocation = (invoiceId, field, value) => {
    setAdjustmentRows(prev => ({
      ...prev,
      [invoiceId]: { ...(prev[invoiceId] || { amount: '', date: formData.date, reference: '' }), [field]: value }
    }));
  };

  const allocationTotal = Object.values(adjustmentRows).reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
  const receiptAmount = Number(formData.amount) || 0;
  const remainingReceipt = amountValue(receiptAmount - allocationTotal);
  const backToBillsRequired = isCashMode(formData.paymentMode) && cashAutoAllocate &&
    hasUnallocatedCashForDueBills(adjustmentInvoices, adjustmentRows, receiptAmount, formData.date);

  const handleAutoAllocateCash = () => {
    setAdjustmentError('');
    setCashAutoAllocate(true);
    setAdjustmentRows(previous => fillCashAllocations(adjustmentInvoices, previous, receiptAmount, formData.date));
  };

  const confirmSaveReceipt = async () => {
    if (savingReceipt) return;
    setError(null);
    setAdjustmentError('');
    setSavingReceipt(true);
    try {
      const allocations = [];
      for (const inv of adjustmentInvoices) {
        const input = adjustmentRows[inv.id] || {};
        const amount = Number(input.amount || 0);
        if (!Number.isFinite(amount) || amount < 0 || Math.abs(amount - amountValue(amount)) > 0.000001) {
          throw new Error('Enter a valid non-negative amount for invoice ' + inv.invoiceNumber + '.');
        }
        if (amount > 0) allocations.push({
          invoiceId: inv.id,
          invoiceNumber: inv.invoiceNumber,
          amount: money(amount),
          date: input.date || formData.date,
          reference: input.reference || inv.invoiceNumber
        });
      }
      if (allocationTotal - receiptAmount > 0.009) {
        throw new Error('Allocated amount cannot be greater than the receipt amount.');
      }

      // Recheck live balances before saving, including adjustments made while the dialog was open.
      const freshRows = await loadAdjustmentData(formData.customerId, editingId);
      // If someone adjusted a selected bill after the dialog opened, require review.
      for (const shown of adjustmentInvoices) {
        if (!shown.oldAmount && !allocations.some(a => a.invoiceId === shown.id)) continue;
        const fresh = freshRows.find(row => row.id === shown.id);
        if (!fresh || fresh.paid !== shown.paid || fresh.outstanding !== shown.outstanding ||
            fresh.oldAmount !== shown.oldAmount || fresh.locked !== shown.locked ||
            fresh.isCancelled !== shown.isCancelled) {
          throw new Error('Balance changed for invoice ' + shown.invoiceNumber +
            '. Choose Back to Receipt and reopen the adjustment to review the latest amount.');
        }
      }
      const freshDraft = Object.fromEntries(allocations.map(a => [a.invoiceId, a]));
      if (isCashMode(formData.paymentMode) && cashAutoAllocate &&
          hasUnallocatedCashForDueBills(freshRows, freshDraft, receiptAmount, formData.date)) {
        throw new Error('Some cash is still unallocated while eligible bills are unpaid. Use Allocate Cash to Bills, or reopen the adjustment if the balance has changed.');
      }
      const changes = planOutstandingChanges(freshRows, allocations);
      const now = new Date().toISOString();
      const savedReceipt = {
        ...formData,
        customerName: selectedCustomer?.name || '',
        customerPhone: selectedCustomer?.phone || '',
        amount: money(receiptAmount),
        allocations,
        billAllocations: [], // Do not let a legacy allocation array reappear after editing.
        unallocatedAmount: money(remainingReceipt),
        // Cash already applied by this receipt is never treated as a new debit.
        cashAllocationPolicy: isCashMode(formData.paymentMode) && cashAutoAllocate ? 'invoice_credit_v1' : '',
        updatedAt: now
      };
      const batch = writeBatch(db);
      const receiptDoc = editingId ? doc(db, 'receipts', editingId) : doc(collection(db, 'receipts'));
      if (editingId) batch.update(receiptDoc, savedReceipt);
      else batch.set(receiptDoc, { ...savedReceipt, createdAt: now });

      const ledgerQuery = query(ledgerCollectionRef, where('receiptNo', '==', formData.receiptNo), where('type', '==', 'receipt'));
      const ledgerSnap = await getDocsFromServer(ledgerQuery);
      const ledgerData = {
        ...savedReceipt,
        type: 'receipt',
        amount: receiptAmount,
        receiptId: receiptDoc.id,
        entryDate: now
      };
      const matchingLedger = ledgerSnap.docs.filter(d => !d.data().receiptId || d.data().receiptId === receiptDoc.id);
      if (matchingLedger.length === 0) batch.set(doc(collection(db, 'accountLedger')), ledgerData);
      else matchingLedger.forEach(d => batch.update(doc(db, 'accountLedger', d.id), ledgerData));

      writeOutstandingChanges(batch, changes, savedReceipt.customerName, formData.date, now);
      // Receipt, ledger, cumulative payment and invoice status commit together.
      await batch.commit();

      let fresh = [...receipts.filter(r => r.id !== receiptDoc.id), { ...savedReceipt, id: receiptDoc.id, amount: receiptAmount }]
        .sort((a, b) => (parseInt(b.receiptNo) || 0) - (parseInt(a.receiptNo) || 0));
      try {
        const snap = await getDocsFromServer(receiptsCollectionRef);
        fresh = snap.docs.map(d => ({ ...d.data(), id: d.id, amount: parseFloat(d.data().amount) || 0 }))
          .sort((a, b) => (parseInt(b.receiptNo) || 0) - (parseInt(a.receiptNo) || 0));
      } catch (err) { console.warn('Receipt saved; refresh failed:', err); }
      setReceipts(fresh);
      setAdjustmentOpen(false);
      resetForm(fresh);
      setError({ message: `Receipt ${editingId ? 'updated' : 'created'} and outstanding adjustments saved successfully.`, severity: 'success' });
    } catch (err) {
      console.error('Receipt save failed:', err);
      setAdjustmentError(err.message || 'Failed to save receipt and outstanding adjustments.');
    } finally {
      setSavingReceipt(false);
    }
  };

  const handleEdit = (receipt) => {
    setAdjustmentInvoices([]);
    setAdjustmentRows({});
    setSelectedCustomer(customers.find(c => c.id === receipt.customerId) || null);
    setEditingId(receipt.id);
    setFormData({
      customerId: receipt.customerId, amount: receipt.amount.toString(), date: receipt.date,
      receiptNo: receipt.receiptNo, paymentMode: receipt.paymentMode || 'Cash', paymentName: receipt.paymentName || '',
      bankId: receipt.bankId || '', bankName: receipt.bankName || '', accountNumber: receipt.accountNumber || '',
      docName: receipt.docName || '', docUrl: receipt.docUrl || '',
      docPublicId: receipt.docPublicId || '', docResourceType: receipt.docResourceType || ''
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const confirmDelete = async () => {
    if (!receiptToDelete || savingReceipt) return;
    setSavingReceipt(true);
    setAdjustmentError('');
    try {
      const rows = await loadAdjustmentData(receiptToDelete.customerId, receiptToDelete.id);
      const changes = planOutstandingChanges(rows, []);
      const q = query(ledgerCollectionRef, where('receiptNo', '==', receiptToDelete.receiptNo), where('type', '==', 'receipt'));
      const ledgerSnap = await getDocsFromServer(q);
      const batch = writeBatch(db);
      batch.delete(doc(db, 'receipts', receiptToDelete.id));
      ledgerSnap.docs.filter(d => !d.data().receiptId || d.data().receiptId === receiptToDelete.id)
        .forEach(d => batch.delete(doc(db, 'accountLedger', d.id)));
      writeOutstandingChanges(batch, changes, receiptToDelete.customerName || '', receiptToDelete.date, new Date().toISOString());
      await batch.commit();

      const fresh = receipts.filter(r => r.id !== receiptToDelete.id);
      setReceipts(fresh);
      setDeleteDialogOpen(false);
      if (editingId === receiptToDelete.id) resetForm(fresh);
      setReceiptToDelete(null);
      setError({ message: 'Receipt deleted and outstanding balances restored successfully!', severity: 'success' });
    } catch (err) {
      setAdjustmentError(err.message || 'Failed to delete receipt safely.');
    } finally {
      setSavingReceipt(false);
    }
  };

  const buildPreviewReceipt = () => {
    return {
      id: editingId || 'preview',
      receiptNo: formData.receiptNo || 'PREVIEW',
      customerId: formData.customerId,
      customerName: selectedCustomer?.name || '',
      customerPhone: selectedCustomer?.phone || '',
      date: formData.date,
      amount: formData.amount || 0,
      paymentMode: formData.paymentMode,
      paymentName: formData.paymentName,
      accountNumber: formData.accountNumber || '',
      docName: formData.docName || '',
      docUrl: formData.docUrl || '',
      docPublicId: formData.docPublicId || '',
      docResourceType: formData.docResourceType || ''
    };
  };

  const buildPDF = (receipt) => {
    try {
      const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      const pageWidth = doc.internal.pageSize.getWidth();

      try {
        if (logoBase64) {
          doc.addImage(logoBase64, 'JPEG', 160, 10, 35, 15);
        }
      } catch (e) {
        console.warn('Logo failed to render in PDF', e);
      }

      doc.setFontSize(16); doc.setFont('helvetica', 'bold');
      doc.text('TRAVELWINGS', pageWidth / 2, 20, { align: 'center' });
      doc.setFontSize(8); doc.setFont('helvetica', 'normal');
      doc.text('H.O: FF8, First Floor, Parsan Samruthi Mahal, Opp. Fathima College, MADURAI - 18.', pageWidth / 2, 25, { align: 'center' });
      doc.text('B.O: 40, Vinayagar Koil St., Vinayagapuram, Opp. Lakshmi Narasimmar Temple,', pageWidth / 2, 30, { align: 'center' });
      doc.text('RED HILLS, CHENNAI - 600 099.', pageWidth / 2, 34, { align: 'center' });
      doc.text('Email: twlixm2@gmail.com | Phone: 7200266119', pageWidth / 2, 39, { align: 'center' });
      doc.setFontSize(14); doc.setFont('helvetica', 'bold');
      doc.text('RECEIPT', pageWidth / 2, 49, { align: 'center' });
      let y = 59;

      let modeText = receipt.paymentMode || 'Cash';
      if (receipt.accountNumber) {
        modeText += ` [A/C: ****${receipt.accountNumber.slice(-4)}]`;
      }

      const rows = [
        ['Receipt No:', receipt.receiptNo],
        ['Date:', receipt.date],
        ['Customer Name:', receipt.customerName],
        ['Amount (₹):', parseFloat(receipt.amount).toFixed(2)],
        ['Payment Mode:', modeText]
      ];
      if (receipt.paymentName) rows.push(['Reference:', receipt.paymentName]);

      doc.setFontSize(11);
      rows.forEach(([label, val]) => {
        doc.setFont('helvetica', 'bold'); doc.text(label, 20, y);
        doc.setFont('helvetica', 'normal'); doc.text(String(val), 60, y);
        y += 8;
      });

      y += 5;
      doc.setFont('helvetica', 'bold'); doc.text('Amount in Words:', 20, y);
      doc.setFont('helvetica', 'normal');
      const words = doc.splitTextToSize(numberToWords(parseFloat(receipt.amount)), 120);
      doc.text(words, 60, y);
      y += (words.length * 5);

      if (receipt.paymentMode !== 'Cash') {
        y += 5; doc.setFont('helvetica', 'italic'); doc.text(`(${receipt.paymentMode} Subject to Realisation)`, 20, y);
      }

      y += 15;
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(9);
      doc.text('*(Bank Transfer Subject to Realisation)*', 20, y);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10);
      const bankY = y + 8;
      doc.text('AC No        : 42719516722', 20, bankY);
      doc.text('AC Name      : Travel wings', 20, bankY + 5);
      doc.text('Bank         : SBI Bank', 20, bankY + 10);
      doc.text('Branch       : Andalpuram', 20, bankY + 15);
      doc.text('City         : Madurai', 20, bankY + 20);
      doc.text('IFS Code     : SBIN 0018158', 20, bankY + 25);
      doc.text('GPAY No      : 7200266119', 20, bankY + 30);

      doc.setFont('helvetica', 'bold');
      doc.text('Scan to pay via UPI', 90, bankY);
      try {
        if (qrBase64) doc.addImage(qrBase64, 'JPEG', 90, bankY + 5, 30, 30);
      } catch (e) { console.warn('QR failed', e); }

      doc.setFont('helvetica', 'normal');
      doc.text('For "TRAVELWINGS"', 150, bankY);
      try {
         if (signatureBase64) doc.addImage(signatureBase64, 'PNG', 145, bankY + 5, 35, 15);
      } catch (e) { console.warn('Signature failed', e); }
      doc.text('Authorised Signatory', 150, bankY + 25);

      const billAllocations = allocationList(receipt);
      if (billAllocations.length) {
        y = bankY + 42;
        const pageHeight = doc.internal.pageSize.getHeight();
        const drawHeading = () => {
          doc.setFontSize(11); doc.setFont('helvetica', 'bold');
          doc.text('Bill-wise Outstanding Adjustments', 20, y);
          y += 8;
          doc.setFontSize(9);
          doc.text('Invoice / Ref.', 20, y);
          doc.text('Prev. credit', 112, y, { align: 'right' });
          doc.text('Adjusted', 150, y, { align: 'right' });
          doc.text('Balance', 190, y, { align: 'right' });
          y += 4;
          doc.line(20, y, 190, y);
          y += 6;
          doc.setFont('helvetica', 'normal');
        };
        if (y + 35 > pageHeight - 15) { doc.addPage(); y = 20; }
        drawHeading();
        billAllocations.forEach(a => {
          const lines = doc.splitTextToSize(allocationInvoiceNo(a) || a.invoiceId || '-', 65);
          const height = Math.max(6, lines.length * 4 + 2);
          if (y + height > pageHeight - 15) { doc.addPage(); y = 20; drawHeading(); }
          doc.text(lines, 20, y);
          doc.text(a.previousCredit == null ? '-' : money(a.previousCredit), 112, y, { align: 'right' });
          doc.text(money(allocationAmount(a)), 150, y, { align: 'right' });
          doc.text(a.remainingAmount == null ? '-' : money(a.remainingAmount), 190, y, { align: 'right' });
          y += height;
        });
        if (y + 12 > pageHeight - 15) { doc.addPage(); y = 20; }
        const allocated = billAllocations.reduce((sum, a) => sum + allocationAmount(a), 0);
        doc.setFont('helvetica', 'bold');
        doc.text('Total allocated: INR ' + money(allocated) + ' | Unallocated: INR ' +
          money(amountValue(receipt.amount) - allocated), 20, y + 5);
      }

      return doc;
    } catch (err) {
      console.error(err);
      setError({ message: 'Failed to generate PDF.', severity: 'error' });
      return null;
    }
  };

  const generatePDF = (receipt) => {
    setIsExporting(true);
    const doc = buildPDF(receipt);
    if (doc) {
      doc.save(`Receipt_${receipt.receiptNo}.pdf`);
    }
    setIsExporting(false);
  };

  const handlePrint = useReactToPrint({
    contentRef: receiptRef,
    documentTitle: `Receipt_${printReceipt?.receiptNo || 'TravelWings'}`,
    onBeforePrint: async () => {
      if (!receiptRef.current) throw new Error('Receipt content is not ready for printing');
    },
    onAfterPrint: () => {
      setIsPrinting(false);
      setPrintReceipt(null);
      if (printTimeoutRef.current) clearTimeout(printTimeoutRef.current);
    },
    onPrintError: (location, error) => {
      console.error(`Print error (${location}):`, error);
      setIsPrinting(false);
      setPrintReceipt(null);
      setError({ message: `Unable to print receipt: ${error.message || 'Please try again.'}`, severity: 'error' });
    },
    pageStyle: `
      @page { size: A4; margin: 10mm; }
      @media print {
        html, body { margin: 0 !important; padding: 0 !important; background: white !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        body * { visibility: hidden; }
        #printable-receipt, #printable-receipt * { visibility: visible; }
        #printable-receipt { position: absolute; left: 0; top: 0; width: 190mm !important; margin: 0 !important; padding: 0 !important; }
        img { max-width: 100%; }
      }
    `
  });

  const triggerPrint = useCallback((receipt) => {
    if (!receipt) { setError('Invalid receipt data'); return; }
    if (isPrinting) return;

    setPrintReceipt(receipt);
    setIsPrinting(true);

    if (printTimeoutRef.current) clearTimeout(printTimeoutRef.current);
    printTimeoutRef.current = setTimeout(() => {
      setIsPrinting(false);
      setPrintReceipt(null);
    }, 10000);
  }, [isPrinting]);

  useEffect(() => {
    if (!printReceipt || !isPrinting) return;
    const timer = setTimeout(async () => {
      try {
        if (!receiptRef.current) throw new Error('Printable receipt element not found');
        await handlePrint();
      } catch (err) {
        console.error('Print failed:', err);
        setIsPrinting(false);
        setPrintReceipt(null);
        setError({ message: `Print failed: ${err.message || 'Please check browser settings.'}`, severity: 'error' });
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [printReceipt, isPrinting, handlePrint]);

  const handlePreviewPrint = () => {
    if (!formData.customerId) { setError('Please select a customer first'); return; }
    triggerPrint(buildPreviewReceipt());
  };

  const handlePreviewExport = () => {
    if (!formData.customerId) { setError('Please select a customer first'); return; }
    generatePDF(buildPreviewReceipt());
  };

  const inputStyle = {
    '& .MuiOutlinedInput-root': {
      borderRadius: 2,
      backgroundColor: '#fff',
      '& fieldset': { borderColor: '#e0e0e0' },
      '&:hover fieldset': { borderColor: '#1976d2' },
    }
  };

  const addBtnStyle = {
    bgcolor: '#1976d2', color: '#fff', borderRadius: 2, height: 56,
    '&:hover': { bgcolor: '#1565c0' }, flexShrink: 0, textTransform: 'none',
    px: 2, whiteSpace: 'nowrap', minWidth: 'auto'
  };

  // ─── Combined filter for receipt history (search + date range) ───
  const filteredReceipts = receipts.filter(r => {
    const term = historySearch.trim().toLowerCase();
    const matchesSearch = !term || [r.customerName, r.receiptNo, ...allocationList(r).map(allocationInvoiceNo)]
      .some(v => String(v || '').toLowerCase().includes(term));

    const rDate = String(r.date || '').slice(0, 10);
    const matchesFrom = !dateFrom || (rDate && rDate >= dateFrom);
    const matchesTo = !dateTo || (rDate && rDate <= dateTo);

    return matchesSearch && matchesFrom && matchesTo;
  });

  const hasActiveFilters = !!(historySearch.trim() || dateFrom || dateTo);

  return (
    <Box sx={{ maxWidth: 1400, margin: '0 auto', pb: 4 }}>

      {/* ─── HERO BANNER ─── */}
      <Box sx={{
        position: 'relative', borderRadius: 3, overflow: 'hidden', mb: 4, px: 4, py: 2.5,
        display: 'flex', flexDirection: 'column', justifyContent: 'center', minHeight: 120,
        background: 'linear-gradient(90deg, #e3f2fd 0%, #bbdefb 100%)',
      }}>
        <Box sx={{
          position: 'absolute', right: 0, top: 0, bottom: 0, width: '70%',
          backgroundImage: "url('/travel-banner.png.png')",
          backgroundSize: 'cover', backgroundPosition: 'center right',
          maskImage: 'linear-gradient(to right, transparent 0%, black 40%)',
          WebkitMaskImage: 'linear-gradient(to right, transparent 0%, black 40%)',
        }} />

        <Box sx={{ zIndex: 1, maxWidth: '60%' }}>
          <Typography variant="h4" fontWeight="800" color="#0d47a1" gutterBottom>
            Receipt Management
          </Typography>
          <Typography variant="subtitle1" color="#424242" fontWeight="500">
            Manage customer payments, issue receipts and track cash flow.
          </Typography>
        </Box>
      </Box>

      {error && <Alert severity={error.severity || 'error'} sx={{ mb: 3 }} onClose={() => setError(null)}>{error.message || error}</Alert>}

      {/* ─── FORM SECTION ─── */}
      <Paper elevation={0} sx={{ p: 4, mb: 4, borderRadius: 3, border: '1px solid #e0e0e0' }}>
        <Box display="flex" justifyContent="space-between" alignItems="center" mb={4}>
          <Box display="flex" alignItems="center" gap={2}>
            <Avatar sx={{ bgcolor: '#1976d2', width: 56, height: 56 }}>
              <ReceiptIcon fontSize="large" />
            </Avatar>
            <Box>
              <Typography variant="h5" fontWeight="bold">
                {editingId ? 'Edit Receipt' : 'Create New Receipt'}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                Enter payment details to record a new transaction
              </Typography>
            </Box>
          </Box>
        </Box>

        <Box component="form" onSubmit={handleSubmit}>
          <Grid container spacing={3}>
            <Grid size={{ xs: 12, md: 6, lg: 4 }}>
              <Typography variant="caption" fontWeight="bold" color="text.secondary" sx={{ mb: 1, display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <Person fontSize="small" color="success" /> Select Customer *
              </Typography>
              <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Autocomplete
                    options={customers
                      .filter(c => c.isActive !== false || c.id === formData.customerId)
                      .sort((a, b) => Number(b.id === formData.customerId) - Number(a.id === formData.customerId))
                      .filter((customer, index, list) => {
                        const normalize = value => String(value || '').trim().toLowerCase();
                        return index === list.findIndex(c =>
                          normalize(c.name) === normalize(customer.name) &&
                          normalize(c.phone) === normalize(customer.phone) &&
                          normalize(c.email) === normalize(customer.email)
                        );
                      })}
                    getOptionLabel={(c) => c?.name || ''}
                    value={selectedCustomer}
                    onChange={(_, value) => handleCustomerSelect(value)}
                    isOptionEqualToValue={(a, b) => a?.id === b?.id}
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
                    disabled={loading || !!editingId}
                    renderOption={(props, option) => (
                      <li {...props} key={option.id}>
                        <Box>
                          <Typography variant="body2" fontWeight="500">
                            {option.name}{option.isActive === false ? ' — Inactive' : ''}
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
                        required
                        sx={inputStyle}
                      />
                    )}
                  />
                </Box>
                <Button variant="contained" onClick={() => setCustomerDialogOpen(true)} sx={addBtnStyle}>
                  + Add
                </Button>
              </Box>
            </Grid>

            <Grid size={{ xs: 12, md: 6, lg: 4 }}>
              <Typography variant="caption" fontWeight="bold" color="text.secondary" sx={{ mb: 1, display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <ReceiptIcon fontSize="small" color="primary" /> Receipt No *
              </Typography>
              <TextField name="receiptNo" value={formData.receiptNo} onChange={handleChange} fullWidth sx={inputStyle} disabled={loading || !!editingId} required />
            </Grid>

            <Grid size={{ xs: 12, md: 6, lg: 4 }}>
              <Typography variant="caption" fontWeight="bold" color="text.secondary" sx={{ mb: 1, display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <CalendarToday fontSize="small" color="warning" /> Date *
              </Typography>
              <TextField name="date" type="date" value={formData.date} onChange={handleChange} fullWidth sx={inputStyle} InputLabelProps={{ shrink: true }} disabled={loading} required />
            </Grid>

            <Grid size={{ xs: 12, md: 6, lg: 4 }}>
              <Typography variant="caption" fontWeight="bold" color="text.secondary" sx={{ mb: 1, display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <AttachMoney fontSize="small" color="success" /> Amount (₹) *
              </Typography>
              <TextField name="amount" type="number" value={formData.amount} onChange={handleChange} fullWidth placeholder="0.00" sx={inputStyle} inputProps={{ min: 0.01, step: 0.01 }} disabled={loading} required />
            </Grid>

            <Grid size={{ xs: 12, md: 6, lg: 4 }}>
              <Typography variant="caption" fontWeight="bold" color="text.secondary" sx={{ mb: 1, display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <Payment fontSize="small" color="info" /> Payment Mode *
              </Typography>
              <FormControl fullWidth sx={inputStyle} required>
                <Select name="paymentMode" value={formData.paymentMode} onChange={handleChange} disabled={loading}>

                  <MenuItem value="Cash">Cash</MenuItem>
                  <MenuItem value="Cheque">Cheque</MenuItem>
                  <MenuItem value="UPI">UPI</MenuItem>
                  <MenuItem value="Credit Card">Credit Card</MenuItem>
                  <MenuItem value="Debit Card">Debit Card</MenuItem>

                  {banks.map(b => (
                    <MenuItem key={b.id} value={b.bankName}>
                      {b.bankName} {b.accountNumber ? `(****${b.accountNumber.slice(-4)})` : ''}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            </Grid>

            {formData.paymentMode !== 'Cash' && (
              <Grid size={{ xs: 12, md: 6, lg: 4 }}>
                <Typography variant="caption" fontWeight="bold" color="text.secondary" sx={{ mb: 1, display: 'flex', alignItems: 'center', gap: 0.5 }}>
                  <AccountBalance fontSize="small" color="secondary" /> Payment Reference / Cheque No
                </Typography>
                <TextField name="paymentName" value={formData.paymentName} onChange={handleChange} fullWidth placeholder="Enter reference number" sx={inputStyle} disabled={loading} />
              </Grid>
            )}
          </Grid>

          {/* ─── Receipt Attachment Upload ─── */}
          <Box sx={{ mt: 3, p: 2, border: '1px dashed #90caf9', borderRadius: 2, bgcolor: '#f8fbff' }}>
            <Box display="flex" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={2}>
              <Box>
                <Typography fontWeight="bold">Receipt Attachment</Typography>
                <Typography variant="caption" color="text.secondary">
                  Upload supporting document or payment proof (PDF, JPG or PNG; maximum 10 MB).
                </Typography>
                {formData.docName && (
                  <Typography variant="body2" color="success.main" sx={{ mt: 0.5 }}>
                    Attached: {formData.docName}
                  </Typography>
                )}
              </Box>
              <Box display="flex" alignItems="center" gap={1} flexWrap="wrap">
                <Button component="label" variant="contained"
                  startIcon={isUploadingDocument ? <CircularProgress size={18} color="inherit" /> : <CloudUpload />}
                  disabled={isUploadingDocument || loading || savingReceipt} sx={{ textTransform: 'none' }}>
                  {isUploadingDocument ? 'Uploading...' : formData.docUrl ? 'Replace Attachment' : 'Upload Attachment'}
                  <input hidden type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" onChange={handleDocUpload} />
                </Button>
                {formData.docUrl && (
                  <Button variant="outlined" startIcon={<Download />}
                    onClick={() => downloadDocument(formData.docUrl, formData.docName)} sx={{ textTransform: 'none' }}>
                    View / Download
                  </Button>
                )}
                {formData.docUrl && (
                  <Button color="error" variant="text"
                    onClick={() => setFormData(prev => ({ ...prev, docName: '', docUrl: '', docPublicId: '', docResourceType: '' }))}
                    sx={{ textTransform: 'none' }}>
                    Remove
                  </Button>
                )}
              </Box>
            </Box>
          </Box>

          {/* ─── Action Buttons ─── */}
          <Box sx={{ mt: 4, display: 'flex', justifyContent: 'flex-end', gap: 2, flexWrap: 'wrap' }}>
            <Button
              variant="outlined"
              onClick={() => resetForm()}
              disabled={loading}
              startIcon={<Clear />}
              sx={{ textTransform: 'none', color: 'text.secondary', borderColor: '#e0e0e0', px: 3 }}
            >
              Clear
            </Button>
            <Button
              type="submit"
              variant="contained"
              disabled={loading}
              startIcon={loading ? <CircularProgress size={20} color="inherit" /> : <Add />}
              sx={{ textTransform: 'none', bgcolor: '#1976d2', '&:hover': { bgcolor: '#1565c0' }, px: 4 }}
            >
              {loading ? 'Saving...' : editingId ? 'Update Receipt' : 'Save Receipt'}
            </Button>
            <Button
              variant="outlined"
              onClick={handlePreviewExport}
              disabled={isExporting || loading}
              startIcon={isExporting ? <CircularProgress size={20} /> : <PictureAsPdfIcon />}
              sx={{ textTransform: 'none', borderColor: '#2e7d32', color: '#2e7d32', px: 4, '&:hover': { borderColor: '#1b5e20', bgcolor: '#e8f5e9' } }}
            >
              {isExporting ? 'Exporting...' : 'Export PDF'}
            </Button>
            <Button
              variant="outlined"
              onClick={handlePreviewPrint}
              disabled={isPrinting || loading}
              startIcon={isPrinting ? <CircularProgress size={20} /> : <Print />}
              sx={{ textTransform: 'none', borderColor: '#ed6c02', color: '#ed6c02', px: 4, '&:hover': { borderColor: '#e65100', bgcolor: '#fff3e0' } }}
            >
              {isPrinting ? 'Printing...' : 'Print'}
            </Button>
          </Box>
        </Box>
      </Paper>

      {/* ─── LIST SECTION ─── */}
      <Paper elevation={0} sx={{ p: 4, borderRadius: 3, border: '1px solid #e0e0e0' }}>
        <Box display="flex" justifyContent="space-between" alignItems="center" gap={2} mb={3} flexWrap="wrap">
          <Box display="flex" alignItems="center" gap={2}>
            <Avatar sx={{ bgcolor: '#2e7d32', width: 56, height: 56 }}><ReceiptIcon fontSize="large" /></Avatar>
            <Box>
              <Typography variant="h5" fontWeight="bold">Receipt History</Typography>
              <Typography variant="body2" color="text.secondary">
                Search by customer / receipt / invoice and filter by date range
              </Typography>
            </Box>
          </Box>

          {/* ─── Filters: Search + Start Date + End Date ─── */}
          <Box sx={{ display: 'flex', gap: 1.5, alignItems: 'center', flexWrap: 'wrap', width: { xs: '100%', md: 'auto' } }}>
            <TextField
              size="small"
              value={historySearch}
              onChange={e => setHistorySearch(e.target.value)}
              placeholder="Search customer / receipt / invoice..."
              sx={{ minWidth: { xs: '100%', sm: 260 } }}
            />
            <TextField
              size="small"
              type="date"
              label="Start Date"
              value={dateFrom}
              onChange={e => setDateFrom(e.target.value)}
              InputLabelProps={{ shrink: true }}
              inputProps={{ max: dateTo || undefined }}
              sx={{ minWidth: 160 }}
            />
            <TextField
              size="small"
              type="date"
              label="End Date"
              value={dateTo}
              onChange={e => setDateTo(e.target.value)}
              InputLabelProps={{ shrink: true }}
              inputProps={{ min: dateFrom || undefined }}
              sx={{ minWidth: 160 }}
            />
            <Button
              variant="outlined"
              size="small"
              startIcon={<Clear />}
              disabled={!hasActiveFilters}
              onClick={() => { setHistorySearch(''); setDateFrom(''); setDateTo(''); }}
              sx={{ textTransform: 'none', height: 40 }}
            >
              Clear
            </Button>
          </Box>
        </Box>

        {hasActiveFilters && (
          <Alert severity="info" sx={{ mb: 2 }} onClose={() => { setHistorySearch(''); setDateFrom(''); setDateTo(''); }}>
            Showing <strong>{filteredReceipts.length}</strong> of <strong>{receipts.length}</strong> receipt(s)
            {dateFrom && dateTo ? ` between ${dateFrom} and ${dateTo}` : dateFrom ? ` from ${dateFrom}` : dateTo ? ` up to ${dateTo}` : ''}
            {historySearch.trim() ? ` matching "${historySearch.trim()}"` : ''}.
          </Alert>
        )}

        <TableContainer>
          <Table>
            <TableHead sx={{ bgcolor: '#f5f5f5' }}>
              <TableRow>
                <TableCell sx={{ fontWeight: 'bold' }}>Receipt No.</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }}>Customer</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }}>Date</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }}>Mode</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }} align="right">Amount (₹)</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }}>Attachment</TableCell>
                <TableCell sx={{ fontWeight: 'bold' }}>Actions</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {filteredReceipts.map(r => (
                <TableRow key={r.id} hover>
                  <TableCell><Typography fontWeight="500">{r.receiptNo}</Typography></TableCell>
                  <TableCell>{r.customerName}</TableCell>
                  <TableCell>{r.date}</TableCell>
                  <TableCell>
                    {r.paymentMode}
                    {r.accountNumber && (
                      <Typography variant="caption" display="block" color="text.secondary">
                        ****{r.accountNumber.slice(-4)}
                      </Typography>
                    )}
                  </TableCell>
                  <TableCell align="right" sx={{ fontWeight: 'bold' }}>
                    {r.amount.toFixed(2)}
                    {allocationList(r).length > 0 && (
                      <Typography variant="caption" color="text.secondary" display="block">
                        Allocated: ₹{money(allocationList(r).reduce((sum, a) => sum + allocationAmount(a), 0))}
                      </Typography>
                    )}
                  </TableCell>
                  <TableCell>
                    {r.docUrl ? (
                      <Tooltip title={`View / download ${r.docName || 'attachment'}`}>
                        <IconButton color="primary" size="small" onClick={() => downloadDocument(r.docUrl, r.docName)}>
                          <Download fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    ) : <Typography variant="caption" color="text.secondary">No file</Typography>}
                  </TableCell>
                  <TableCell>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      <Tooltip title="Print Receipt">
                        <IconButton color="warning" onClick={() => triggerPrint(r)} size="small" disabled={isPrinting}>
                          <Print fontSize="small" />
                        </IconButton>
                      </Tooltip>
                      <Tooltip title="Export PDF">
                        <IconButton onClick={() => generatePDF(r)} color="secondary" size="small" disabled={isExporting}>
                          <PictureAsPdfIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                      <Tooltip title="Edit Receipt">
                        <IconButton onClick={() => handleEdit(r)} color="primary" size="small">
                          <Edit fontSize="small" />
                        </IconButton>
                      </Tooltip>
                      <Tooltip title="Delete Receipt">
                        <IconButton onClick={() => { setReceiptToDelete(r); setAdjustmentError(''); setDeleteDialogOpen(true); }} color="error" size="small">
                          <Delete fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    </Box>
                  </TableCell>
                </TableRow>
              ))}
              {filteredReceipts.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} align="center" sx={{ py: 4 }}>
                    <Typography color="textSecondary">
                      {hasActiveFilters
                        ? 'No receipts match the current filters. Try adjusting the dates or search.'
                        : 'No receipts found'}
                    </Typography>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </TableContainer>
      </Paper>

      {/* ─── Bill-wise Customer Ledger Adjustment ─── */}
      <Dialog open={adjustmentOpen} onClose={() => !savingReceipt && setAdjustmentOpen(false)} maxWidth="xl" fullWidth>
        <DialogTitle sx={{ bgcolor: '#e65100', color: '#fff', fontWeight: 800 }}>
          Bill-by-Bill Adjustment of Receipt Amount
        </DialogTitle>
        <DialogContent sx={{ pt: 3 }}>
          <Box sx={{ textAlign: 'center', mb: 2 }}>
            <Typography fontWeight="bold" color="secondary.main">Account: {selectedCustomer?.name || '-'}</Typography>
            <Typography fontWeight="bold" color="secondary.main">Receipt Amount: ₹{receiptAmount.toFixed(2)}</Typography>
          </Box>
          {adjustmentError && <Alert severity="error" sx={{ mb: 2 }}>{adjustmentError}</Alert>}
          <Alert severity="info" sx={{ mb: 2 }}>
            Previous Credit includes advance payments, earlier receipt allocations and saved Outstanding adjustments without counting the same payment twice.
          </Alert>
          {isCashMode(formData.paymentMode) && (
            <Alert severity={editingId && !cashAutoAllocate ? 'warning' : 'success'} sx={{ mb: 2 }}
              action={<Button color="inherit" size="small" onClick={handleAutoAllocateCash} disabled={savingReceipt}>
                Allocate Cash to Bills
              </Button>}>
              {editingId && !cashAutoAllocate
                ? 'Older receipt: check whether this cash was already posted through Outstanding. If it was not, allocate it to the correct bills and save. Do not apply a payment twice.'
                : 'Cash is already received. Review the allocation against unpaid bills below. You may change the invoice selection. Only an amount greater than the eligible unpaid bills stays as customer credit.'}
            </Alert>
          )}
          {backToBillsRequired && (
            <Alert severity="warning" sx={{ mb: 2 }}>Allocate the remaining cash to the eligible unpaid bills before saving.</Alert>
          )}
          {adjustmentInvoices.some(inv => inv.locked) && (
            <Alert severity="warning" sx={{ mb: 2 }}>
              A historical allocation is locked because its invoice was cancelled or its earlier cumulative payment cannot be safely separated. Existing amounts are preserved; reconcile them before editing or deleting those allocations.
            </Alert>
          )}
          <TextField fullWidth size="small" label="Search invoice number" value={adjustmentSearch}
            onChange={e => setAdjustmentSearch(e.target.value)} sx={{ mb: 2 }} />
          <TableContainer component={Paper} variant="outlined" sx={{ maxHeight: 430 }}>
            <Table stickyHeader size="small">
              <TableHead><TableRow sx={{ '& th': { bgcolor: '#f4f5f7', fontWeight: 800 } }}>
                <TableCell width="5%">S No.</TableCell><TableCell>Invoice / Ref.</TableCell><TableCell>Date</TableCell>
                <TableCell align="right">Bill Amount (₹)</TableCell><TableCell align="right">Previous Credit (₹)</TableCell>
                <TableCell align="right">Outstanding (₹)</TableCell><TableCell width="16%">Adjust Amount (₹)</TableCell>
                <TableCell width="16%">Adjustment Date</TableCell>
                <TableCell align="right">Balance After (₹)</TableCell>
              </TableRow></TableHead>
              <TableBody>
                {adjustmentInvoices.filter(inv => String(inv.invoiceNumber).toLowerCase().includes(adjustmentSearch.toLowerCase())).map((inv, idx) => (
                  <TableRow key={inv.id} hover>
                    <TableCell>{idx + 1}</TableCell>
                    <TableCell><Typography fontWeight={700}>{inv.invoiceNumber}</Typography><Typography variant="caption" color="text.secondary">{inv.id}</Typography></TableCell>
                    <TableCell>{inv.date || '-'}</TableCell>
                    <TableCell align="right">{inv.total.toFixed(2)}</TableCell>
                    <TableCell align="right">{inv.paid.toFixed(2)}</TableCell>
                    <TableCell align="right" sx={{ color: 'error.main', fontWeight: 700 }}>{inv.outstanding.toFixed(2)}</TableCell>
                    <TableCell><TextField size="small" type="number" fullWidth value={adjustmentRows[inv.id]?.amount || ''}
                      disabled={inv.locked || savingReceipt}
                      inputProps={{ min: 0, max: inv.maxAllocation, step: '0.01' }}
                      error={Number(adjustmentRows[inv.id]?.amount || 0) > inv.maxAllocation + 0.009 || Number(adjustmentRows[inv.id]?.amount || 0) < 0}
                      onChange={e => changeAllocation(inv.id, 'amount', e.target.value)} /></TableCell>
                    <TableCell><TextField size="small" type="date" fullWidth value={adjustmentRows[inv.id]?.date || formData.date}
                      disabled={inv.locked || savingReceipt}
                      onChange={e => changeAllocation(inv.id, 'date', e.target.value)} InputLabelProps={{ shrink: true }} /></TableCell>
                    <TableCell align="right" sx={{ fontWeight: 700, color: 'success.main' }}>
                      {money(inv.locked ? inv.outstanding : inv.outstanding - amountValue(adjustmentRows[inv.id]?.amount))}
                    </TableCell>
                  </TableRow>
                ))}
                {adjustmentInvoices.length === 0 && <TableRow><TableCell colSpan={9} align="center" sx={{ py: 4 }}>No open invoices found for this customer. You can still save the receipt as unallocated credit.</TableCell></TableRow>}
              </TableBody>
            </Table>
          </TableContainer>
          <Grid container spacing={2} sx={{ mt: 2 }}>
            <Grid size={{ xs: 12, md: 4 }}><Paper variant="outlined" sx={{ p: 2 }}><Typography variant="caption">Receipt Amount</Typography><Typography variant="h6" fontWeight={800}>₹{receiptAmount.toFixed(2)}</Typography></Paper></Grid>
            <Grid size={{ xs: 12, md: 4 }}><Paper variant="outlined" sx={{ p: 2 }}><Typography variant="caption">Total Allocated (Credit)</Typography><Typography variant="h6" color="success.main" fontWeight={800}>₹{allocationTotal.toFixed(2)}</Typography></Paper></Grid>
            <Grid size={{ xs: 12, md: 4 }}><Paper variant="outlined" sx={{ p: 2 }}><Typography variant="caption">{isCashMode(formData.paymentMode) ? 'Unallocated Cash Credit' : 'Unallocated Amount'}</Typography><Typography variant="h6" color={remainingReceipt > 0.009 ? 'warning.main' : 'success.main'} fontWeight={800}>₹{remainingReceipt.toFixed(2)}</Typography></Paper></Grid>
          </Grid>
          <Alert severity="info" sx={{ mt: 2 }}>
            Enter the credit amount against each invoice. Confirming saves the receipt once in Customer Ledger and updates the same invoice-wise balances used by Outstanding Management. Previous payments are not added to this receipt amount. Print or export the saved receipt from Receipt History to include bill-wise adjustments.
          </Alert>
        </DialogContent>
        <DialogActions sx={{ p: 2 }}>
          <Button onClick={() => setAdjustmentOpen(false)} disabled={savingReceipt}>Back to Receipt</Button>
          <Button variant="contained" onClick={confirmSaveReceipt} disabled={savingReceipt || backToBillsRequired || allocationTotal - receiptAmount > 0.009 || adjustmentInvoices.some(inv => {
            const n = Number(adjustmentRows[inv.id]?.amount || 0);
            return !Number.isFinite(n) || n < 0 || n > inv.maxAllocation + 0.009;
          })}
            startIcon={savingReceipt ? <CircularProgress size={18} color="inherit" /> : <Add />}>
            {savingReceipt ? 'Saving...' : 'Confirm & Save Receipt'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* ─── Dialogs ─── */}
      <Dialog open={deleteDialogOpen} onClose={() => !savingReceipt && setDeleteDialogOpen(false)}>
        <DialogTitle>Delete Receipt?</DialogTitle>
        <DialogContent>
          {adjustmentError && <Alert severity="error" sx={{ mb: 2 }}>{adjustmentError}</Alert>}
          <Typography>This will remove the entry from the Account Ledger and reverse its invoice allocations where they can be safely identified. This cannot be undone.</Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteDialogOpen(false)} disabled={savingReceipt}>Cancel</Button>
          <Button onClick={confirmDelete} color="error" variant="contained" disabled={savingReceipt}>{savingReceipt ? 'Deleting...' : 'Delete'}</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={customerDialogOpen} onClose={() => setCustomerDialogOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Add New Customer</DialogTitle>
        <DialogContent>
          <TextField
            fullWidth label="Name *" value={newCustomer.name}
            onChange={(e) => setNewCustomer(p => ({ ...p, name: e.target.value }))}
            sx={{ mt: 1 }} autoFocus
          />
          <TextField
            fullWidth label="Phone" value={newCustomer.phone}
            onChange={(e) => setNewCustomer(p => ({ ...p, phone: e.target.value }))}
            sx={{ mt: 2 }}
          />
          <TextField
            fullWidth label="Email" value={newCustomer.email}
            onChange={(e) => setNewCustomer(p => ({ ...p, email: e.target.value }))}
            sx={{ mt: 2 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => { setCustomerDialogOpen(false); setNewCustomer({ name: '', phone: '', email: '' }); }}>Cancel</Button>
          <Button
            variant="contained"
            onClick={handleSaveNewCustomer}
            disabled={!newCustomer.name.trim()}
            sx={{ bgcolor: '#1976d2', '&:hover': { bgcolor: '#1565c0' } }}
          >
            Save Customer
          </Button>
        </DialogActions>
      </Dialog>

      <PrintableReceipt ref={receiptRef} receipt={printReceipt} key={printReceipt?.id || 'default'} />
    </Box>
  );
};

export default Receipt;