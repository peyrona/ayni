/* fx.js - live exchange rates, cross-checked, for Calculator (and Trips through it).
 *
 * window.AyniFx. The RATE is never hard-coded: it comes from up to six
 * independent free services (no key) and each currency is cross-checked between
 * them. A currency no pair agrees on has no VERIFIED rate; approx() then gives
 * the middle of what the sources said, for the page to show as approximate, in
 * its warning style. Moved here from trips/currency.js (2026-10-28), where it
 * was fetched per currency on demand.
 *
 * The verified rates are kept on this device (localStorage), so a conversion
 * shows at once and offline; they are fetched again when older than 6 hours,
 * every hour that passes, and when the connection comes back; while a currency
 * is not verified or a source failed, every hour. rate() and convert() are
 * synchronous - they read only that copy - so Calculator calls them on every key.
 *
 *   AyniFx.start()               load the kept rates, refresh them in the background
 *   AyniFx.onChange( fn )        fn() when new rates arrive or the connection state changes
 *   AyniFx.rate( from, to )      1 `from` = this many `to`, or null (no verified rate)
 *   AyniFx.convert( n, from, to )
 *   AyniFx.approx( from, to )    when rate() is null: { rate, spread, one }, or null (no source at all)
 *   AyniFx.check( code )         how `code` was checked, for the "rate check" sheet
 *   AyniFx.date() / offline()    day of the rates ("2026-10-27") / last refresh failed
 *   AyniFx.CODES                 the currencies offered (a traveller's set)
 *   AyniFx.name( code ) / symbol( code ) / digits( code )   in the interface language
 */
( function ()
{
    'use strict';

    //------------------------------------------------------------------------//
    // VERIFICATION PROTOCOL - his rules; change them only on his word:
    //   1. Take the sources in order, skipping any that has no rate for the currency.
    //   2. Compare each source that gives one with every earlier source that gave one,
    //      in order. The first pair whose rates differ by no more than the tolerance
    //      (0.01, or 0.25 % of the rate when that is more) verifies the rate (their
    //      average is used). Until 2026-12-12 only CONSECUTIVE pairs counted (1st-2nd,
    //      2nd-3rd...); any pair is his call of that day: two sources that agreed
    //      were often never compared, because a third one sat between them.
    //   3. If no pair agrees, the rate is NOT verified: rate() is null and the page
    //      says so plainly. approx() then gives the median of what the sources said,
    //      with how far apart they were, for the page to show as approximate (his call,
    //      2026-12-12: a marked approximation beats no number). Never a hard-coded
    //      number: with no source at all there is none.
    // The tolerance is RELATIVE for big rates (his call, 2026-09-28): an absolute 0.01
    // asked 1 EUR = 179 JPY, 29 500 VND or 20 400 IDR to agree to 0.005 % or less, which
    // no two sources ever do (live, that day: JPY 179.28 vs 179.19, VND 29 528 vs 29 590 -
    // 0.05 % and 0.21 %). Rates near 1 keep the 0.01 floor: 1.1385 vs 1.1392 is fine.
    const TOLERANCE_ABS = 0.01;     // the floor: two quoted rates may always differ this much
    const TOLERANCE_REL = 0.0025;   // ...or 0.25 % of the bigger rate, when that is more

    function tolerance( a, b ) { return Math.max( TOLERANCE_ABS, TOLERANCE_REL * Math.max( Math.abs( a ), Math.abs( b ) ) ); }
    function agree( a, b )     { return Math.abs( a - b ) <= tolerance( a, b ); }
    // The tolerance for the sheet's words, two significant figures: 0.01, 0.45, 74.
    function toleranceText( a, b ) { return String( Number( tolerance( a, b ).toPrecision( 2 ) ) ); }

    // Priority-ordered sources, each the whole EUR table in one call. read( json )
    // gives { rates: { CODE: EUR->CODE }, asOf } or a reason it failed; a rate may be
    // text ("1.1385"), fetchOne() makes it a number. The daily ones come first and
    // are asked together; the `live` ones (they move by the minute, so they agree
    // less with a daily table) are asked only when a currency is still not verified.
    // mirror: where a failed fetch is tried again (the source's own fallback address).
    const SOURCES = [
        { name: 'Frankfurter (ECB reference rates)', url: 'https://api.frankfurter.dev/v1/latest?base=EUR',
          read: function( d ) { return d && d.rates ? { rates: d.rates, asOf: d.date } : 'lookup failed'; } },
        { name: 'exchangerate-api.com (open access)', url: 'https://open.er-api.com/v6/latest/EUR',
          read: function( d ) { return d && d.result === 'success' && d.rates ? { rates: d.rates, asOf: d.time_last_update_utc } : 'lookup failed'; } },
        { name: 'FloatRates', url: 'https://www.floatrates.com/daily/eur.json',
          read: function( d )
          {
              const rates = {};
              let   asOf  = null;
              Object.keys( d || {} ).forEach( function( k ) { const x = d[ k ]; if( x && x.code ) { rates[ x.code ] = x.rate; asOf = asOf || x.date; } } );
              return Object.keys( rates ).length ? { rates: rates, asOf: asOf } : 'lookup failed';
          } },
        { name: 'fawazahmed0/currency-api', url: 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/eur.json',
          mirror: 'https://latest.currency-api.pages.dev/v1/currencies/eur.json',
          read: function( d )
          {
              if( ! d || ! d.eur ) return 'lookup failed';
              const rates = {};
              Object.keys( d.eur ).forEach( function( k ) { rates[ k.toUpperCase() ] = d.eur[ k ]; } );
              return { rates: rates, asOf: d.date };
          } },
        { name: 'Coinbase', url: 'https://api.coinbase.com/v2/exchange-rates?currency=EUR', live: true,
          read: function( d ) { return d && d.data && d.data.rates ? { rates: d.data.rates, asOf: null } : 'lookup failed'; } },   // it gives no date
        { name: 'fxratesapi.com', url: 'https://api.fxratesapi.com/latest?base=EUR', live: true,
          read: function( d ) { return d && d.success && d.rates ? { rates: d.rates, asOf: d.date } : 'lookup failed'; } }
    ];

    // The currencies offered: every one Trips can detect from a place, plus the
    // Americas' that a traveller from Spain meets most.
    const CODES = [ 'EUR', 'USD', 'GBP', 'CHF', 'JPY', 'CNY', 'CAD', 'MXN', 'ARS', 'BRL', 'CLP', 'COP', 'PEN', 'DOP',
                    'NOK', 'SEK', 'DKK', 'ISK', 'PLN', 'CZK', 'HUF', 'RON', 'TRY', 'RUB',
                    'THB', 'VND', 'IDR', 'MYR', 'SGD', 'PHP', 'INR', 'KRW', 'TWD', 'HKD', 'AUD', 'NZD',
                    'ILS', 'AED', 'QAR', 'SAR', 'EGP', 'MAD', 'ZAR', 'KES' ];

    const KEY       = 'ayni-fx';
    const MAX_AGE   = 6 * 3600e3;
    const RETRY_AGE = 50 * 60e3;    // a currency not verified or a source failed: again on the next hourly tick

    // kept = { fetched, codes, from, sources: [ { source, ok, asOf, rates: { CODE: n } } | { source, ok: false, reason } ] }
    // codes: the CODES it was fetched for; from: the SOURCES' names. A currency (DOP) or a source added since:
    // fetch again at once, not 6 hours later.
    let kept      = null;
    let verified  = {};       // CODE -> EUR->CODE, from kept
    let approxed  = {};       // CODE -> { rate, spread, n }, from kept: the currencies no pair agreed on
    let isOffline = false;
    let busy      = null;
    let started   = false;
    const listeners = [];

    function lang() { return window.Ayni ? Ayni.i18n.lang() : ( navigator.language || 'en' ); }

    //------------------------------------------------------------------------//
    // THE CHECK - the protocol over the kept sources, for one currency. Same shape
    // Trips' sheet had: { code, results, verified, compared }, plus approx when
    // nothing was verified and a source gave a rate: { rate, spread, n }.

    function check( code ) { return checkIn( kept ? kept.sources : [], code ); }

    function checkIn( srcs, code )
    {
        const results    = [];
        const compared   = [];
        const successful = [];
        let   ver        = null;

        for( const s of srcs )
        {
            let r;
            if( ! s.ok )                          r = { ok: false, source: s.source, reason: s.reason };
            else if( code === 'EUR' )             r = { ok: true, rate: 1, asOf: s.asOf, source: s.source };
            else if( typeof s.rates[ code ] !== 'number' ) r = { ok: false, source: s.source, reason: 'does not track ' + code };
            else                                  r = { ok: true, rate: s.rates[ code ], asOf: s.asOf, source: s.source };
            results.push( r );

            if( ! r.ok )
                continue;   // no data from this source - not a slot, just skip it

            for( const prev of successful )     // every earlier source that gave a rate, in order
            {
                compared.push( { a: prev, b: r, diff: Math.abs( prev.rate - r.rate ) } );

                if( agree( prev.rate, r.rate ) )
                {
                    ver = { rate: ( prev.rate + r.rate ) / 2, sourceA: prev, sourceB: r };
                    break;
                }
            }

            successful.push( r );

            if( ver )
                break;
        }

        return { code: code, results: results, verified: ver, compared: compared, approx: ver ? null : median( successful ) };
    }

    // The middle of the rates the sources gave (one wrong source cannot drag it, as
    // it would an average) and how far apart they were: 0.012 = 1.2 %.
    function median( list )
    {
        if( ! list.length ) return null;
        const v   = list.map( function( r ) { return r.rate; } ).sort( function( a, b ) { return a - b; } );
        const mid = v.length >> 1;
        const m   = v.length % 2 ? v[ mid ] : ( v[ mid - 1 ] + v[ mid ] ) / 2;
        return { rate: m, spread: ( v[ v.length - 1 ] - v[ 0 ] ) / m, n: v.length };
    }

    function verifyAll( srcs )
    {
        const out = {};
        CODES.forEach( function( c ) { const k = checkIn( srcs, c ); if( k.verified ) out[ c ] = k.verified.rate; } );
        return out;
    }

    function approxAll( srcs )
    {
        const out = {};
        CODES.forEach( function( c ) { const k = checkIn( srcs, c ); if( k.approx ) out[ c ] = k.approx; } );
        return out;
    }

    //------------------------------------------------------------------------//
    // FETCHING - the daily sources together, then the live ones only if a currency
    // in CODES is still not verified.

    // A fetch that failed on the way (no network, a timeout, HTTP 429 or 5xx) is
    // tried once more 2 s later, on the source's mirror when it has one. A source
    // that answered is not asked again: it would only repeat its number.
    async function fetchOne( src )
    {
        const first = await fetchFrom( src, src.url );
        if( ! first.again ) return first.got;
        await new Promise( function( ok ) { setTimeout( ok, 2000 ); } );
        return ( await fetchFrom( src, src.mirror || src.url ) ).got;
    }

    async function fetchFrom( src, url )
    {
        try
        {
            const res = await fetch( url, { cache: 'no-cache', signal: AbortSignal.timeout( 8000 ) } );

            if( ! res.ok )
                return { again: res.status === 429 || res.status >= 500, got: { ok: false, source: src.name, reason: 'HTTP ' + res.status } };

            const got = src.read( await res.json() );

            if( typeof got === 'string' )
                return { got: { ok: false, source: src.name, reason: got } };

            const rates = {};
            CODES.forEach( function( c ) { const v = Number( got.rates[ c ] ); if( isFinite( v ) && v > 0 ) rates[ c ] = v; } );
            return { got: { ok: true, source: src.name, asOf: dayOf( got.asOf ), rates: rates } };
        }
        catch( _ )
        {
            return { again: true, got: { ok: false, source: src.name, reason: 'network error' } };
        }
    }

    // "Tue, 27 Oct 2026 00:02:31 +0000" or "2026-10-27" -> "2026-10-27"
    function dayOf( s )
    {
        if( /^\d{4}-\d{2}-\d{2}$/.test( s || '' ) ) return s;
        const t = Date.parse( s );
        return isNaN( t ) ? null : new Date( t ).toISOString().slice( 0, 10 );
    }

    async function fetchAll()
    {
        const sources = [];

        for( const live of [ false, true ] )
        {
            const wave = SOURCES.filter( function( s ) { return !! s.live === live; } );
            sources.push.apply( sources, await Promise.all( wave.map( fetchOne ) ) );
            const now = verifyAll( sources );
            if( CODES.every( function( c ) { return c in now; } ) ) break;
        }

        const okCount  = function( list ) { return list.filter( function( s ) { return s.ok; } ).length; };
        const answered = okCount( sources );

        // Fewer than two answers can verify nothing: keep what this device had.
        if( answered < 2 && kept && okCount( kept.sources || [] ) >= 2 )
        {
            setOffline( true );
            return;
        }

        // Nothing kept yet: the failed answers are shown (the sheet says why),
        // but not stamped nor saved, so the next refresh tries again.
        kept     = { fetched: answered < 2 ? 0 : Date.now(), codes: CODES.slice(), from: sourceNames(), sources: sources };
        verified = verifyAll( sources );
        approxed = approxAll( sources );
        if( answered >= 2 ) try { localStorage.setItem( KEY, JSON.stringify( kept ) ); } catch( e ) {}
        isOffline = answered < 2;
        fire();
    }

    function sourceNames() { return SOURCES.map( function( s ) { return s.name; } ); }
    function covers( list, want ) { return Array.isArray( list ) && want.every( function( x ) { return list.indexOf( x ) >= 0; } ); }

    function refresh( force )
    {
        const same  = kept && covers( kept.codes, CODES ) && covers( kept.from, sourceNames() );
        const whole = kept && kept.sources.every( function( s ) { return s.ok; } ) && CODES.every( function( c ) { return c in verified; } );
        if( ! force && same && Date.now() - kept.fetched < ( whole ? MAX_AGE : RETRY_AGE ) ) return Promise.resolve();
        if( ! busy ) busy = fetchAll().finally( function() { busy = null; } );
        return busy;
    }

    function setOffline( v ) { if( isOffline !== v ) { isOffline = v; fire(); } }
    function fire() { listeners.forEach( function( fn ) { try { fn(); } catch( e ) {} } ); }

    function start()
    {
        if( started ) return refresh();
        started = true;
        window.addEventListener( 'online',  function() { refresh( true ); } );
        window.addEventListener( 'offline', function() { setOffline( true ); } );
        setInterval( function() { refresh(); }, 3600e3 );
        return refresh();
    }

    //------------------------------------------------------------------------//
    // READING

    function rate( from, to )
    {
        if( from === to ) return 1;
        const a = from === 'EUR' ? 1 : verified[ from ];
        const b = to   === 'EUR' ? 1 : verified[ to ];
        return a > 0 && b > 0 ? b / a : null;
    }

    function convert( n, from, to ) { const k = rate( from, to ); return k === null ? null : n * k; }

    // Only when rate() is null: the pair with the median for each currency no pair
    // of sources agreed on (the verified rate for the other). spread: how far apart
    // the sources were, over both currencies; one: a currency had a single source,
    // nothing to check it against. null when a currency has no source at all.
    function approx( from, to )
    {
        if( rate( from, to ) !== null ) return null;
        const a = side( from ), b = side( to );
        return a && b ? { rate: b.rate / a.rate, spread: a.spread + b.spread, one: a.n === 1 || b.n === 1 } : null;
    }

    function side( code )
    {
        if( code === 'EUR' )       return { rate: 1, spread: 0, n: 2 };
        if( verified[ code ] > 0 ) return { rate: verified[ code ], spread: 0, n: 2 };
        return approxed[ code ] || null;
    }

    // The newest day among the sources that answered.
    function date()
    {
        if( ! kept ) return null;
        const days = kept.sources.map( function( s ) { return s.asOf; } ).filter( Boolean ).sort();
        return days.length ? days[ days.length - 1 ] : null;
    }

    // Names and symbols come from the browser in the interface language
    // (Intl.DisplayNames), so there is no list of them to translate.
    let names = null;
    function name( code )
    {
        try
        {
            if( names === null )
                names = Intl.DisplayNames ? new Intl.DisplayNames( [ lang() ], { type: 'currency' } ) : false;
            if( names ) return names.of( code ) || code;
        }
        catch( e ) {}
        return code;
    }

    function symbol( code )
    {
        try
        {
            const p = new Intl.NumberFormat( lang(), { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol' } )
                .formatToParts( 0 ).find( function( x ) { return x.type === 'currency'; } );
            return p ? p.value : code;
        }
        catch( e ) { return code; }
    }

    // A currency's own decimals: 2 for most, 0 for JPY or CLP.
    function digits( code )
    {
        try { return new Intl.NumberFormat( 'en', { style: 'currency', currency: code } ).resolvedOptions().maximumFractionDigits; }
        catch( e ) { return 2; }
    }

    try
    {
        const k = JSON.parse( localStorage.getItem( KEY ) );
        if( k && Array.isArray( k.sources ) ) { kept = k; verified = verifyAll( k.sources ); approxed = approxAll( k.sources ); }
    }
    catch( e ) {}

    window.AyniFx = {
        CODES: CODES,
        SOURCES: SOURCES,
        start: start,
        refresh: refresh,
        onChange: function( fn ) { listeners.push( fn ); },
        rate: rate,
        convert: convert,
        approx: approx,
        check: check,
        agree: agree,
        toleranceText: toleranceText,
        date: date,
        offline: function() { return isOffline; },
        name: name,
        symbol: symbol,
        digits: digits
    };
} )();
