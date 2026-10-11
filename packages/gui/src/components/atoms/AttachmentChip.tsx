import React, { useEffect, useState } from 'react';
import { Box, Typography } from '@mui/material';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import type { AttachmentMeta } from '../../types';
import { formatBytes } from '../../utils/contentParts';
import { eventsChannel } from '../../utils/eventsChannel';


interface AttachmentChipProps {
  attachment: AttachmentMeta;
}

const AttachmentChip: React.FC<AttachmentChipProps> = ({ attachment }) => {
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const isImage = attachment.mimeType.startsWith('image/');

  // Images are stored as blobs in the DB; fetch the bytes and preview via
  // an object URL. Non-images render a plain chip with icon + name + size.
  useEffect(() => {
    if (!isImage) return;
    const channel = eventsChannel();
    let objectUrl: string | null = null;
    let cancelled = false;
    channel
      .getFile(attachment.id)
      .then((file) => {
        if (cancelled || !file) return;
        objectUrl = URL.createObjectURL(new Blob([file.data], { type: file.mime }));
        setImageUrl(objectUrl);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [attachment.id, isImage]);

  return (
    <Box
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        backgroundColor: 'action.hover',
        borderRadius: 1,
        px: 1,
        py: 0.5,
        maxWidth: '100%',
      }}
    >
      {imageUrl ? (
        <Box
          component="img"
          src={imageUrl}
          alt={attachment.filename}
          sx={{ width: 32, height: 32, objectFit: 'cover', borderRadius: 0.5, flexShrink: 0 }}
        />
      ) : (
        <AttachFileIcon sx={{ fontSize: 18, flexShrink: 0 }} />
      )}
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="caption" noWrap sx={{ display: 'block', maxWidth: 160 }}>
          {attachment.filename}
        </Typography>
        <Typography variant="caption" sx={{ opacity: 0.6 }}>
          {formatBytes(attachment.size)}
        </Typography>
      </Box>
    </Box>
  );
};

export default AttachmentChip;
