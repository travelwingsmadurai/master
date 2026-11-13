// src/components/BankSelector.js
import React, { useState, useEffect } from 'react';
import { Autocomplete, TextField, CircularProgress } from '@mui/material';
import { collection, getDocs } from 'firebase/firestore';
import { db } from '../config/firebase';

const BankSelector = ({ value, onChange, required = false, label = "Select Bank" }) => {
  const [banks, setBanks] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchBanks = async () => {
      try {
        const snap = await getDocs(collection(db, 'banks'));
        const data = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        setBanks(data);
      } catch (err) {
        console.error("Failed to load banks", err);
      } finally {
        setLoading(false);
      }
    };
    fetchBanks();
  }, []);

  return (
    <Autocomplete
      options={banks}
      loading={loading}
      value={value || null}
      onChange={(event, newValue) => {
        onChange(newValue); // Returns the full bank object (id, bankName, accountNumber)
      }}
      getOptionLabel={(option) => 
        `${option.bankName} - ${'•'.repeat(Math.max(0, (option.accountNumber || '').length - 4))}${(option.accountNumber || '').slice(-4)}`
      }
      isOptionEqualToValue={(option, val) => option.id === val?.id}
      renderInput={(params) => (
        <TextField
          {...params}
          label={label}
          required={required}
          placeholder="Search bank..."
          InputProps={{
            ...params.InputProps,
            endAdornment: (
              <React.Fragment>
                {loading ? <CircularProgress color="inherit" size={20} /> : null}
                {params.InputProps.endAdornment}
              </React.Fragment>
            ),
          }}
        />
      )}
    />
  );
};

export default BankSelector;