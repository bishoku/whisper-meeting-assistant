import { useCallback, useState } from 'react';
import * as api from '../api';

export function useDiarization() {
  const [isLoading, setIsLoading] = useState(false);
  const load = useCallback(async () => {
    setIsLoading(true);
    try {
      const { diarization_model_dir } = await api.getDownloadedModels();
      await api.loadDiarizationModel(diarization_model_dir || await api.downloadDiarizationModels());
    } finally {
      setIsLoading(false);
    }
  }, []);
  const unload = useCallback(() => api.loadDiarizationModel(null), []);
  return { load, unload, isLoading };
}
