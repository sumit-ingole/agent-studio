import React, { useEffect, useMemo, useRef, useState } from 'react';

interface DynamicPreviewProps {
  files: Record<string, string>;
  framework: 'react' | 'html';
  componentName: string;
  features?: string[];
  previewData?: Record<string, unknown>;
  onInvalid?: (reason: string) => void;
}

const isStyleFile = (filename: string) => /\.(css|scss|sass)$/i.test(filename);
const getStyles = (files: Record<string, string>) =>
  Object.entries(files)
    .filter(([filename]) => isStyleFile(filename))
    .map(([, content]) => content)
    .join('\n');

const getMockProps = (features: string[], previewData?: Record<string, unknown>) => {
  if (previewData && typeof previewData === 'object' && !Array.isArray(previewData)) {
    return previewData;
  }
  const props: Record<string, unknown> = {};
  if (features.includes('list') || features.includes('table')) {
    props.items = Array.from({ length: 5 }, (_, index) => ({
      id: index + 1,
      label: `Item ${index + 1}`,
    }));
  }
  if (features.includes('dropdown') || features.includes('select')) {
    props.options = ['Option A', 'Option B', 'Option C'];
  }
  if (features.includes('button')) {
    props.children = 'Action';
  }
  return props;
};

const selectPreviewFile = (files: Record<string, string>, framework: 'react' | 'html') => {
  const filenames = Object.keys(files);
  if (framework === 'react') return filenames.find((filename) => /\.(tsx|jsx)$/i.test(filename));
  return filenames.find((filename) => filename.endsWith('.html'));
};

const stripImports = (code: string) =>
  code
    .replace(
      /import\s+([A-Za-z_$][\w$]*)\s+from\s+['"][^'"]+\.(?:module\.)?(?:css|scss|sass)['"];?/g,
      'const $1 = new Proxy({}, { get: (_, key) => key });'
    )
    .replace(/import\s+[^;]+from\s+['"][^'"]+['"];?/g, '')
    .replace(/import\s+['"][^'"]+['"];?/g, '');

const getScripts = (files: Record<string, string>, htmlFile: string) =>
  Object.entries(files)
    .filter(([filename]) => filename !== htmlFile && /\.js$/i.test(filename))
    .map(([, content]) => content)
    .join('\n');

// Generated code is untrusted. Without allow-same-origin the frame gets an opaque origin, so it
// cannot read this page or call the API with the user's session cookies.
const PREVIEW_SANDBOX = 'allow-scripts allow-forms allow-modals';
const PREVIEW_MESSAGE = 'adio-preview';

// Versions are pinned and checked with SRI. Update the version and the hash together.
const REACT_PREVIEW_SCRIPTS = [
  {
    src: 'https://unpkg.com/react@18.3.1/umd/react.production.min.js',
    integrity: 'sha384-DGyLxAyjq0f9SPpVevD6IgztCFlnMF6oW/XQGmfe+IsZ8TqEiDrcHkMLKI6fiB/Z',
  },
  {
    src: 'https://unpkg.com/react-dom@18.3.1/umd/react-dom.production.min.js',
    integrity: 'sha384-gTGxhz21lVGYNMcdJOyq01Edg0jhn/c22nsx0kyqP0TxaV5WVdsSH1fSDUf5YJj1',
  },
  {
    src: 'https://unpkg.com/@babel/standalone@8.1.9/babel.min.js',
    integrity: 'sha384-5zTwgcsw1Dxbsbh3fMxXlVdHDNnuN1M0tr+UPPKrNbjRvcPfmphW6lq1H1De71uk',
  },
];

const toInlineJson = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

const buildHtmlDocument = (
  files: Record<string, string>,
  previewFile: string,
  previewProps: Record<string, unknown>
) =>
  `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${getStyles(files)}</style></head><body>${files[previewFile]}<script>window.previewData=${toInlineJson(previewProps)};</script><script>${getScripts(files, previewFile)}</script></body></html>`;

// Runs inside the sandboxed frame, so it is a string and uses nothing from this module.
const reactPreviewRuntime = `
(function () {
  var input = window.__PREVIEW__;
  var settled = false;
  function report(error) {
    if (settled) return;
    settled = true;
    parent.postMessage({ type: input.messageType, error: error }, '*');
  }
  window.addEventListener('error', function (event) {
    report(event.message || 'The generated component could not be rendered.');
  });
  if (!window.React || !window.ReactDOM || !window.Babel) {
    report('The preview compiler could not be loaded.');
    return;
  }
  function isRenderable(value) {
    return (
      typeof value === 'function' ||
      (value && typeof value === 'object' && '$$typeof' in value &&
        ('type' in value || '_payload' in value))
    );
  }
  try {
    var code = Babel.transform(input.source, {
      presets: [
        ['typescript', { ignoreExtensions: true }],
        ['react', { runtime: 'classic' }],
      ],
      plugins: ['syntax-jsx', 'transform-modules-commonjs'],
      sourceType: 'module',
    }).code;
    var module = { exports: {} };
    var hooks = 'useState,useEffect,useMemo,useCallback,useRef,memo,Fragment';
    var run = new Function('React', 'exports', 'module',
      'const {' + hooks + '} = React;' + code + '\\nreturn module.exports;');
    var exported = run(React, module.exports, module);
    var named = Object.keys(exported).filter(function (name) {
      return name !== '__esModule' && typeof exported[name] === 'function';
    })[0];
    var Component = [exported.default, exported[input.componentName], exported[named]].find(isRenderable);
    if (!Component) throw new Error('The entry file did not export a React component.');
    var props = input.props;
    if (input.mockClick) {
      props.onClick = function () { window.alert('Action triggered'); };
    }
    var Ready = function () {
      React.useEffect(function () { report(null); }, []);
      return React.createElement(Component, props);
    };
    ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Ready));
  } catch (error) {
    report(error instanceof Error ? error.message : 'The generated component could not be compiled.');
  }
})();
`;

const buildReactDocument = (input: {
  source: string;
  styles: string;
  componentName: string;
  props: Record<string, unknown>;
  mockClick: boolean;
}) => {
  const { styles, ...runtimeInput } = input;
  const scripts = REACT_PREVIEW_SCRIPTS.map(
    ({ src, integrity }) =>
      `<script src="${src}" integrity="${integrity}" crossorigin="anonymous"></script>`
  ).join('');
  const data = toInlineJson({ ...runtimeInput, messageType: PREVIEW_MESSAGE });
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${styles}</style></head><body><div id="root"></div>${scripts}<script>window.__PREVIEW__=${data};</script><script>${reactPreviewRuntime}</script></body></html>`;
};

export const DynamicPreview: React.FC<DynamicPreviewProps> = ({
  files,
  framework,
  componentName,
  features = [],
  previewData,
  onInvalid,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const previewFile = useMemo(() => selectPreviewFile(files, framework), [files, framework]);
  const previewProps = useMemo(() => getMockProps(features, previewData), [features, previewData]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    setRenderError(null);

    const fail = (message: string) => {
      setRenderError(message);
      onInvalid?.(message);
    };

    if (!previewFile) {
      fail('No entry file was generated for this preview.');
      return;
    }

    const frame = document.createElement('iframe');
    frame.title = `Generated ${framework === 'html' ? 'HTML' : 'React'} component preview`;
    frame.className = 'h-[420px] w-full border-0 bg-white';
    frame.setAttribute('sandbox', PREVIEW_SANDBOX);
    frame.srcdoc =
      framework === 'html'
        ? buildHtmlDocument(files, previewFile, previewProps)
        : buildReactDocument({
            source: stripImports(files[previewFile]),
            styles: getStyles(files),
            componentName,
            props: previewProps,
            mockClick: !previewData && features.includes('button'),
          });

    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow || event.data?.type !== PREVIEW_MESSAGE) return;
      if (typeof event.data.error === 'string') fail(event.data.error);
    };
    window.addEventListener('message', onMessage);
    container.appendChild(frame);

    return () => {
      window.removeEventListener('message', onMessage);
      frame.remove();
    };
  }, [
    componentName,
    features,
    files,
    framework,
    onInvalid,
    previewData,
    previewFile,
    previewProps,
  ]);

  return (
    <div className="preview-shell">
      <div className="preview-shell__header">Live Component Preview</div>
      <div ref={containerRef} className="preview-shell__body" />
      {renderError && <div className="preview-shell__error">Preview issue: {renderError}</div>}
    </div>
  );
};

export default DynamicPreview;
