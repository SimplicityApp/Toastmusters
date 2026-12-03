import { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import Toast from '../components/Toast';

const ToastContext = createContext(null);

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error('useToast must be used within ToastProvider');
  }
  return context;
}

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  // Auto-remove timers still waiting. They are cleared when the provider goes
  // away: one left behind would set state on a page that is no longer there.
  const timers = useRef(new Set());
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    const pending = timers.current;
    return () => {
      gone.current = true;
      pending.forEach(clearTimeout);
      pending.clear();
    };
  }, []);

  const showToast = useCallback((message, type = 'info', duration = 3000) => {
    const id = Date.now().toString() + Math.random().toString(36).substr(2, 9);
    const newToast = { id, message, type, duration };
    
    // A call that arrives after the provider has gone (a late answer to
    // something the page asked for) has nothing to show and starts no timer.
    if (gone.current) return id;
    setToasts(prev => [...prev, newToast]);
    
    // Auto-remove after duration
    if (duration > 0) {
      const timer = setTimeout(() => {
        timers.current.delete(timer);
        setToasts(prev => prev.filter(toast => toast.id !== id));
      }, duration);
      timers.current.add(timer);
    }
    
    return id;
  }, []);

  const removeToast = useCallback((id) => {
    setToasts(prev => prev.filter(toast => toast.id !== id));
  }, []);

  return (
    <ToastContext.Provider value={{ showToast, removeToast }}>
      {children}
      <div className="fixed top-4 right-4 z-[9999] flex flex-col items-end">
        {toasts.map(toast => (
          <Toast
            key={toast.id}
            message={toast.message}
            type={toast.type}
            duration={toast.duration}
            onClose={() => removeToast(toast.id)}
          />
        ))}
      </div>
    </ToastContext.Provider>
  );
}
