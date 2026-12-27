// media/canvas/searchBox.jsx
// Header search: type a function name, pick a result, the node is selected and framed.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { searchNodes } from './search.js';

export default function SearchBox({ nodes, onPick }) {
    const [query, setQuery] = useState('');
    const [open, setOpen] = useState(false);
    const [active, setActive] = useState(0);
    const inputRef = useRef(null);
    const boxRef = useRef(null);
    const results = useMemo(() => searchNodes(nodes, query), [nodes, query]);

    useEffect(() => {
        setActive(0);
    }, [query]);

    useEffect(() => {
        const onDocumentDown = (event) => {
            if (boxRef.current && !boxRef.current.contains(event.target)) {
                setOpen(false);
            }
        };
        document.addEventListener('pointerdown', onDocumentDown);
        return () => document.removeEventListener('pointerdown', onDocumentDown);
    }, []);

    const pick = (result) => {
        if (!result) {
            return;
        }
        onPick(result.id);
        setOpen(false);
        setQuery('');
        if (inputRef.current) {
            inputRef.current.blur();
        }
    };

    const onKeyDown = (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            pick(results[active]);
            return;
        }
        if (event.key === 'Escape') {
            setOpen(false);
            setQuery('');
            return;
        }
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            setOpen(true);
            setActive((index) => Math.min(results.length - 1, index + 1));
            return;
        }
        if (event.key === 'ArrowUp') {
            event.preventDefault();
            setActive((index) => Math.max(0, index - 1));
        }
    };

    return (
        <div className="cf-search" ref={boxRef}>
            <input
                ref={inputRef}
                type="search"
                className="cf-search-input"
                placeholder="搜索函数…"
                value={query}
                onChange={(event) => {
                    setQuery(event.target.value);
                    setOpen(true);
                }}
                onFocus={() => setOpen(true)}
                onKeyDown={onKeyDown}
                aria-label="按函数名搜索节点"
            />
            {open && query.trim() ? (
                results.length === 0 ? (
                    <div className="cf-search-empty">没有匹配的函数</div>
                ) : (
                    <ul className="cf-search-results" role="listbox">
                        {results.map((result, index) => (
                            <li key={result.id}>
                                <button
                                    type="button"
                                    role="option"
                                    aria-selected={index === active}
                                    className={'cf-search-item' + (index === active ? ' cf-search-item-active' : '')}
                                    onPointerEnter={() => setActive(index)}
                                    onClick={() => pick(result)}
                                    title={result.id}
                                >
                                    <span className="cf-search-label">{result.label}</span>
                                    <span className="cf-search-where">{result.secondary || result.kind}</span>
                                </button>
                            </li>
                        ))}
                    </ul>
                )
            ) : null}
        </div>
    );
}
