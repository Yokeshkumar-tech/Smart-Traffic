import { useState, useEffect, useRef } from 'react';
import { Search, MapPin, Loader2 } from 'lucide-react';
import styles from './LocationSearch.module.css';

export default function LocationSearch({ label, placeholder, value, onSelect, disabled }) {
  const [query, setQuery] = useState(value?.name || '');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [showDropdown, setShowDropdown] = useState(false);
  const dropdownRef = useRef(null);

  useEffect(() => {
    setQuery(value?.name || '');
  }, [value?.name]);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setShowDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const searchNominatim = async (searchText) => {
    if (!searchText || searchText.length < 3) {
      setResults([]);
      return;
    }
    
    setLoading(true);
    try {
      // Biasing search to Tamil Nadu, India for relevance (can be adjusted)
      const biasedQuery = `${searchText}, Tamil Nadu, India`;
      
      const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(biasedQuery)}&limit=5&addressdetails=1`);
      if (!res.ok) throw new Error('Geocoding failed');
      const data = await res.json();
      
      // If biased query fails, try fallback without bias
      if (data.length === 0) {
         const fallbackRes = await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(searchText)}&limit=5`);
         const fallbackData = await fallbackRes.json();
         setResults(fallbackData);
      } else {
         setResults(data);
      }
      setShowDropdown(true);
    } catch (error) {
      console.error('Geocoding error:', error);
    } finally {
      setLoading(false);
    }
  };

  const handleInputChange = (e) => {
    const text = e.target.value;
    setQuery(text);
    
    // Debounce search
    clearTimeout(window.searchTimeout);
    window.searchTimeout = setTimeout(() => {
      searchNominatim(text);
    }, 500);
  };

  const handleSelect = (item) => {
    const lat = parseFloat(item.lat);
    const lng = parseFloat(item.lon);
    const name = item.display_name.split(',')[0] + (item.address?.city || item.address?.town ? `, ${item.address.city || item.address.town}` : '');
    
    setQuery(name);
    setShowDropdown(false);
    onSelect({ lat, lng, name });
  };

  return (
    <div className={styles.container} ref={dropdownRef}>
      <label className={styles.label}>{label}</label>
      <div className={styles.inputWrapper}>
        <Search size={16} className={styles.icon} />
        <input
          className={styles.input}
          value={query}
          onChange={handleInputChange}
          placeholder={placeholder}
          disabled={disabled}
          onFocus={() => { if (results.length > 0) setShowDropdown(true); }}
        />
        {loading && <Loader2 size={16} className={`${styles.iconRight} animate-spin`} />}
      </div>
      
      {showDropdown && results.length > 0 && (
        <ul className={styles.dropdown}>
          {results.map((item, idx) => (
            <li key={idx} className={styles.dropdownItem} onClick={() => handleSelect(item)}>
              <MapPin size={14} className={styles.itemIcon} />
              <div className={styles.itemText}>
                <div className={styles.itemTitle}>{item.display_name.split(',')[0]}</div>
                <div className={styles.itemSub}>{item.display_name}</div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
