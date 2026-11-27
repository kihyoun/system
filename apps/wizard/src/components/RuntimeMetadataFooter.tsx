import { Box } from '@mui/material';
import { useI18n } from '../i18n';
import { useRuntimeMetadata } from '../runtime/useRuntimeMetadata';

export default function RuntimeMetadataFooter() {
  const { t } = useI18n();
  const { controllerVersion, wizard } = useRuntimeMetadata();
  const unavailable = t('Version unavailable');
  return (
    <Box
      component="dl"
      aria-label={t('Running versions')}
      sx={{
        display: 'flex',
        flexWrap: 'wrap',
        justifyContent: 'center',
        columnGap: 2,
        rowGap: 0.25,
        m: 0,
        mt: 1,
        typography: 'caption',
        opacity: 0.85,
        '& > div': {
          display: 'inline-flex',
          flexWrap: 'wrap',
          justifyContent: 'center',
          gap: 0.5,
          maxWidth: '100%',
        },
        '& dd': { m: 0, fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere', minWidth: 0 },
      }}
    >
      <div>
        <dt>{t('System Bootstrapper version')}</dt>
        <dd>{controllerVersion ?? unavailable}</dd>
      </div>
      <div>
        <dt>{t('Wizard version')}</dt>
        <dd>{wizard?.version ?? unavailable}</dd>
      </div>
      {wizard && (
        <>
          <div>
            <dt>{t('Commit')}</dt>
            <dd>
              <code title={wizard.revision}>{wizard.revision.slice(0, 8)}</code>
            </dd>
          </div>
          <div>
            <dt>{t('Built')}</dt>
            <dd>
              <time dateTime={wizard.createdAt}>
                {wizard.createdAt.slice(0, 19).replace('T', ' ')} UTC
              </time>
            </dd>
          </div>
          {wizard.buildId && (
            <div>
              <dt>{t('Build ID')}</dt>
              <dd>{wizard.buildId}</dd>
            </div>
          )}
        </>
      )}
    </Box>
  );
}
