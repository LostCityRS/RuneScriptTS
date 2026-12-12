import { ANTLRErrorListener, CommonTokenStream, ParserRuleContext, RecognitionException, Recognizer, type ATNConfigSet, type BitSet, type DFA, type Parser } from 'antlr4ng';

import { RuneScriptLexer } from '#/antlr/RuneScriptLexer.js';
import { RuneScriptParser } from '#/antlr/RuneScriptParser.js';

import { ParserErrorListener } from '#/compiler/ParserErrorListener.js';
import { StrictFeatureLevel } from '#/compiler/StrictFeatureLevel.js';

import { DynamicCommandHandler } from '#/compiler/configuration/command/DynamicCommandHandler.js';
import { TypeCheckingContext } from '#/compiler/configuration/command/TypeCheckingContext.js';

import { DiagnosticMessage } from '#/compiler/diagnostics/DiagnosticMessage.js';
import { Diagnostics } from '#/compiler/diagnostics/Diagnostics.js';

import { ClientScriptSymbol, ScriptSymbol } from '#/compiler/symbol/ScriptSymbol.js';
import { BasicSymbol, ConstantSymbol, LocalVariableSymbol, RuneScriptSymbol } from '#/compiler/symbol/Symbol.js';
import { SymbolTable } from '#/compiler/symbol/SymbolTable.js';
import { SymbolType } from '#/compiler/symbol/SymbolType.js';

import { CommandTrigger } from '#/compiler/trigger/CommandTrigger.js';
import { TriggerManager } from '#/compiler/trigger/TriggerManager.js';
import { TriggerType } from '#/compiler/trigger/TriggerType.js';

import { MetaType } from '#/compiler/type/MetaType.js';
import { PrimitiveType } from '#/compiler/type/PrimitiveType.js';
import { TupleType } from '#/compiler/type/TupleType.js';
import { Type } from '#/compiler/type/Type.js';
import { TypeManager } from '#/compiler/type/TypeManager.js';

import { ArrayType } from '#/compiler/type/wrapped/ArrayType.js';
import { GameVarType } from '#/compiler/type/wrapped/GameVarType.js';

import { AstVisitor } from '#/parser/ast/AstVisitor.js';
import { Node } from '#/parser/ast/Node.js';
import { ScriptFile } from '#/parser/ast/ScriptFile.js';
import { Script } from '#/parser/ast/Scripts.js';
import { Token } from '#/parser/ast/Token.js';

import { ArithmeticExpression } from '#/parser/ast/expr/ArithmeticExpression.js';
import { CalcExpression } from '#/parser/ast/expr/CalcExpression.js';
import { ClientScriptExpression } from '#/parser/ast/expr/ClientScriptExpression.js';
import { ConditionExpression } from '#/parser/ast/expr/ConditionExpression.js';
import { Expression } from '#/parser/ast/expr/Expression.js';
import { Identifier } from '#/parser/ast/expr/Identifier.js';
import { JoinedStringExpression } from '#/parser/ast/expr/JoinedStringExpression.js';
import { ParenthesizedExpression } from '#/parser/ast/expr/ParenthesizedExpression.js';
import { ExpressionStringPart, StringPart } from '#/parser/ast/expr/StringPart.js';

import { CallExpression } from '#/parser/ast/expr/call/CallExpression.js';
import { CommandCallExpression } from '#/parser/ast/expr/call/CommandCallExpression.js';
import { JumpCallExpression } from '#/parser/ast/expr/call/JumpCallExpression.js';
import { ProcCallExpression } from '#/parser/ast/expr/call/ProcCallExpression.js';

import { BooleanLiteral } from '#/parser/ast/expr/literal/BooleanLiteral.js';
import { CharacterLiteral } from '#/parser/ast/expr/literal/CharacterLiteral.js';
import { CoordLiteral } from '#/parser/ast/expr/literal/CoordLiteral.js';
import { IntegerLiteral } from '#/parser/ast/expr/literal/IntegerLiteral.js';
import { Literal } from '#/parser/ast/expr/literal/Literal.js';
import { NullLiteral } from '#/parser/ast/expr/literal/NullLiteral.js';
import { StringLiteral } from '#/parser/ast/expr/literal/StringLiteral.js';

import { ConstantVariableExpression } from '#/parser/ast/expr/variable/ConstantVariableExpression.js';
import { GameVariableExpression } from '#/parser/ast/expr/variable/GameVariableExpression.js';
import { LocalVariableExpression } from '#/parser/ast/expr/variable/LocalVariableExpression.js';

import { ArrayDeclarationStatement } from '#/parser/ast/statement/ArrayDeclarationStatement.js';
import { AssignmentStatement } from '#/parser/ast/statement/AssignmentStatement.js';
import { BlockStatement } from '#/parser/ast/statement/BlockStatement.js';
import { DeclarationStatement } from '#/parser/ast/statement/DeclarationStatement.js';
import { EmptyStatement } from '#/parser/ast/statement/EmptyStatement.js';
import { ExpressionStatement } from '#/parser/ast/statement/ExpressionStatement.js';
import { IfStatement } from '#/parser/ast/statement/IfStatement.js';
import { ReturnStatement } from '#/parser/ast/statement/ReturnStatement.js';
import { SwitchCase } from '#/parser/ast/statement/SwitchCase.js';
import { SwitchStatement } from '#/parser/ast/statement/SwitchStatement.js';
import { WhileStatement } from '#/parser/ast/statement/WhileStatement.js';

import { ScriptParser } from '#/parser/parser/ScriptParser.js';
import { StringCharStream } from '#/parser/parser/StringCharStream.js';
import { AstBuilder } from '#/parser/parser/AstBuilder.js';

/**
 * An implementation of [AstVisitor] that implements all remaining semantic/type
 * checking required to safely build scripts. This implementation assumes [ScriptRegistration]
 * is run beforehand.
 */
export class TypeChecking extends AstVisitor<void> {
    private static readonly DISABLED_ENUM_COMMANDS = new Set(['enum']);
    private static readonly DISABLED_STRUCT_COMMANDS = new Set(['struct_param']);
    private static readonly DISABLED_DB_COMMANDS = new Set(['db_find', 'db_find_refine', 'db_find_with_count', 'db_find_refine_with_count', 'db_getfield']);

    /**
     * The trigger that represents 'command'.
     */
    private readonly commandTrigger: TriggerType;

    /**
     * The trigger that represents `proc`.
     */
    private readonly procTrigger: TriggerType;

    /**
     * The trigger that represents `clientscript`. This trigger is optional.
     */
    private readonly clientscriptTrigger: TriggerType | null;

    /**
     * The trigger that represents `label`. This trigger is optional.
     */
    private readonly labelTrigger: TriggerType | null;

    /**
     * The current table. This is updated each time when entering a new script or block.
     */
    private table: SymbolTable;

    /**
     * A set of symbols that are currently being evaluated. Used to prevent re-entering
     * a constant and causing a stack overflow.
     */
    private readonly constantsBeingEvaluated: Set<RuneScriptSymbol>;

    /**
     * Cache for parsed constant expressions to avoid re-parsing the same value.
     */
    private readonly constantExpressionCache: Map<string, ParserRuleContext | null>;

    constructor(
        protected readonly typeManager: TypeManager,
        protected readonly triggerManager: TriggerManager,
        protected readonly rootTable: SymbolTable,
        protected readonly dynamicCommands: Map<string, DynamicCommandHandler>,
        protected readonly diagnostics: Diagnostics,
        private readonly features: StrictFeatureLevel = {}
    ) {
        super();
        this.commandTrigger = this.triggerManager.find('command');
        this.procTrigger = this.triggerManager.find('proc');
        this.clientscriptTrigger = this.triggerManager.findOrNull('clientscript');
        this.labelTrigger = this.triggerManager.findOrNull('label');

        this.table = this.rootTable;

        this.constantsBeingEvaluated = new Set();
        this.constantExpressionCache = new Map();
    }

    private isDisabledTypeName(typeText: string): boolean {
        const text = typeText.toLowerCase();
        const baseText = text.endsWith('array') ? text.substring(0, text.length - 5) : text;
        if (this.features.booleans === false && baseText === PrimitiveType.BOOLEAN.representation) return true;
        if (this.features.enums === false && baseText === 'enum') return true;
        if (this.features.structs === false && baseText === 'struct') return true;
        if (this.features.dbtables === false && (baseText === 'dbtable' || baseText === 'dbrow' || baseText === 'dbcolumn')) return true;
        return false;
    }

    private isDisabledCommandName(name: string): boolean {
        if (this.features.enums === false && TypeChecking.DISABLED_ENUM_COMMANDS.has(name)) return true;
        if (this.features.structs === false && TypeChecking.DISABLED_STRUCT_COMMANDS.has(name)) return true;
        if (this.features.dbtables === false && TypeChecking.DISABLED_DB_COMMANDS.has(name)) return true;
        return false;
    }

    /**
     * Sets the active [table] to [newTable] and runs [block] then sets [table] back to what it was originally.
     */
    private scoped(newTable: SymbolTable, block: () => void): void {
        const oldTable = this.table;
        this.table = newTable;
        block();
        this.table = oldTable;
    }

    override visitScriptFile(scriptFile: ScriptFile): void {
        // Visit all scripts in the file.
        this.visitNodes(scriptFile.scripts);
    }

    override visitScript(script: Script): void {
        this.scoped(script.block, () => {
            /**
             * Visit all statements, we don't need to do anything else with the
             * script since all the other stuff is handled in pre-type checking.
             */
            this.visitNodes(script.statements);
        });
    }

    override visitBlockStatement(blockStatement: BlockStatement): void {
        this.scoped(this.table.createSubTable(), () => {
            // Visit all statements.
            this.visitNodes(blockStatement.statements);
        });
    }

    override visitReturnStatement(returnStatement: ReturnStatement): void {
        const script = returnStatement.findParentByType(Script);
        if (script == null) {
            /**
             * A return statement should always be within a script,
             * if not then we have problems!
             */
            returnStatement.reportError(this.diagnostics, DiagnosticMessage.RETURN_ORPHAN);
            return;
        }
        // Use the return types from the script node and get the types being returned.
        const expectedTypes = TupleType.toList(script.returnType);
        const actualTypes = this.typeHintExpressionList(expectedTypes, returnStatement.expressions);

        // Convert the types into a single type.
        const expectedType = TupleType.fromList(expectedTypes);
        const actualType = TupleType.fromList(actualTypes);

        // Type check
        this.checkTypeMatch(returnStatement, expectedType, actualType);
    }

    override visitIfStatement(ifStatement: IfStatement): void {
        this.checkCondition(ifStatement.condition);
        this.visitNodeOrNull(ifStatement.thenStatement);
        this.visitNodeOrNull(ifStatement.elseStatement);
    }

    override visitWhileStatement(whileStatement: WhileStatement): void {
        this.checkCondition(whileStatement.condition);
        this.visitNodeOrNull(whileStatement.thenStatement);
    }

    /**
     * Handles type hinting and visiting the expression, then checking if it is a valid conditional
     * expression. If the condition returns anything other than `boolean`, or is not a valid
     * condition expression, an error is emitted.
     */
    private checkCondition(expression: Expression) {
        // Type hint and visit condition.
        expression.typeHint = PrimitiveType.BOOLEAN;

        // Attempts to find the first expression that isn't a binary expression or parenthesis expression.
        const invalidExpression = this.findInvalidConditionExpression(expression);
        if (invalidExpression == null) {
            /**
             * Visit expression and type check it, we don't visit outside this because we don't want
             * to report type mismatches AND invalid condition at the same time.
             */
            this.visitNodeOrNull(expression);
            this.checkTypeMatch(expression, PrimitiveType.BOOLEAN, expression.type ?? MetaType.Error);
        } else {
            // Report invalid condition expression on the erroneous node.
            invalidExpression.reportError(this.diagnostics, DiagnosticMessage.CONDITION_INVALID_NODE_TYPE);
        }
    }

    /**
     * Finds the first [Expression] node in the tree that is not either a [BinaryExpression] or
     * [ParenthesizedExpression]. If `null` is returned then that means the whole tree is valid
     * is all valid conditional expressions.
     */
    private findInvalidConditionExpression(expression: Expression): Node | null {
        if (expression instanceof ConditionExpression) {
            const op = expression.operator.text;
            if (op === '|' || op === '&') {
                /**
                 * Check the left side and return it if it isn't null, otherwise
                 * return the value of the right side.
                 */
                return this.findInvalidConditionExpression(expression.left) ?? this.findInvalidConditionExpression(expression.right);
            } else {
                // All other operators are valid.
                return null;
            }
        } else if (expression instanceof ParenthesizedExpression) {
            return this.findInvalidConditionExpression(expression.expression);
        } else {
            return expression;
        }
    }

    override visitSwitchStatement(switchStatement: SwitchStatement): void {
        const typeName = switchStatement.typeToken.text.replace('switch_', '');
        const type = this.typeManager.findOrNull(typeName);

        // Notify invalid type.
        if (!type) {
            switchStatement.typeToken.reportError(this.diagnostics, DiagnosticMessage.GENERIC_INVALID_TYPE, typeName);
        } else if (type.options && !type.options.allowSwitch) {
            switchStatement.typeToken.reportError(this.diagnostics, DiagnosticMessage.SWITCH_INVALID_TYPE, type.representation);
        }

        switchStatement.type = type;

        // Type hint the condition and visit it.
        const condition = switchStatement.condition;
        condition.typeHint = type;
        this.visitNodeOrNull(condition);
        this.checkTypeMatch(condition, type, condition.type ?? MetaType.Error);

        /**
         * Visit all the cases, cases will be type checked here.
         */
        let defaultCase: SwitchCase | null = null;
        for (const caseEntry of switchStatement.cases) {
            if (caseEntry.isDefault) {
                if (defaultCase == null) {
                    defaultCase = caseEntry;
                } else {
                    caseEntry.reportError(this.diagnostics, DiagnosticMessage.SWITCH_DUPLICATE_DEFAULT);
                }
            }
            this.visitNodeOrNull(caseEntry);
        }
        switchStatement.defaultCase = defaultCase;
    }

    override visitSwitchCase(switchCase: SwitchCase): void {
        const parentSwitch = switchCase.findParentByType(SwitchStatement);
        if (!parentSwitch) {
            switchCase.reportError(this.diagnostics, DiagnosticMessage.CASE_WITHOUT_SWITCH);
            return;
        }
        const switchType = parentSwitch.type;

        // Visit the case keys
        for (const key of switchCase.keys) {
            // Type hint and visit so we can access more information in constant expression check.
            key.typeHint = switchType;
            this.visitNodeOrNull(key);

            if (!this.isConstantExpression(key)) {
                key.reportError(this.diagnostics, DiagnosticMessage.SWITCH_CASE_NOT_CONSTANT);
                continue;
            }

            // Expression is a constant, now we need to verify the types match.
            this.checkTypeMatch(key, switchType, key.type);
        }

        this.scoped(this.table.createSubTable(), () => {
            // Visit the statements.
            this.visitNodes(switchCase.statements);
        });
    }

    /**
     * Checks if the result of [expression] is known at compile time.
     */
    public isConstantExpression(expression: Expression): boolean {
        if (expression instanceof ConstantVariableExpression) {
            return true;
        }

        if (expression instanceof StringLiteral) {
            /**
             * We need to special case this since it's possible for a string literal to have been
             * transformed into another expression type (e.g graphic or clientscript).
             */
            const sub = expression.subExpression;
            return sub == null || this.isConstantExpression(sub);
        }

        if (expression instanceof Literal) {
            return true;
        }

        if (expression instanceof Identifier) {
            const ref = expression.reference;
            return ref == null || this.isConstantSymbol(ref);
        }

        return false;
    }

    /**
     * Checks if the value of [symbol] is known at compile time.
     */
    private isConstantSymbol(symbol: RuneScriptSymbol): boolean {
        return symbol instanceof BasicSymbol || symbol instanceof ConstantSymbol;
    }

    override visitDeclarationStatement(declarationStatement: DeclarationStatement): void {
        if (this.features.procs === false) {
            declarationStatement.reportError(this.diagnostics, DiagnosticMessage.FEATURE_DISABLED_LOCAL);
            return;
        }

        if (this.features.topLevelDefOnly && !(declarationStatement.parent instanceof Script)) {
            declarationStatement.reportError(this.diagnostics, DiagnosticMessage.LOCAL_DECLARATION_NOT_TOPLEVEL);
            return;
        }

        const typeName = declarationStatement.typeToken.text.replace(/^def_/, '');
        const name = declarationStatement.name.text;
        let type = this.typeManager.findOrNull(typeName);

        // Notify invalid type.
        if (this.isDisabledTypeName(typeName)) {
            declarationStatement.typeToken.reportError(this.diagnostics, DiagnosticMessage.FEATURE_DISABLED_TYPE, typeName);
            type = MetaType.Error;
        } else if (!type) {
            declarationStatement.typeToken.reportError(this.diagnostics, DiagnosticMessage.GENERIC_INVALID_TYPE, typeName);
        } else if (type !== MetaType.Error && type.options && !type.options.allowDeclaration) {
            declarationStatement.typeToken.reportError(this.diagnostics, DiagnosticMessage.LOCAL_DECLARATION_INVALID_TYPE, type.representation);
        }

        // Attempt to insert the local variable into the symbol table and display error if failed to insert.
        const symbol = new LocalVariableSymbol(name, type ?? MetaType.Error);
        const inserted = this.table.insert(SymbolType.localVariable(), symbol);
        if (!inserted) {
            declarationStatement.name.reportError(this.diagnostics, DiagnosticMessage.SCRIPT_LOCAL_REDECLARATION, name);
        }

        // Visit the initializer if it exists to resolve references in it.
        const initializer = declarationStatement.initializer;
        if (initializer != null) {
            // Type hint that we want whatever the declaration type is then visit.
            initializer.typeHint = symbol.type;
            this.visitNodeOrNull(initializer);
            this.checkTypeMatch(initializer, symbol.type, initializer.type ?? MetaType.Error);
        }
        declarationStatement.symbol = symbol;
    }

    override visitArrayDeclarationStatement(arrayDeclarationStatement: ArrayDeclarationStatement): void {
        if (this.features.procs === false) {
            arrayDeclarationStatement.reportError(this.diagnostics, DiagnosticMessage.FEATURE_DISABLED_LOCAL);
            return;
        }

        if (this.features.topLevelDefOnly && !(arrayDeclarationStatement.parent instanceof Script)) {
            arrayDeclarationStatement.reportError(this.diagnostics, DiagnosticMessage.LOCAL_DECLARATION_NOT_TOPLEVEL);
            return;
        }

        const typeName = arrayDeclarationStatement.typeToken.text.replace(/^def_/, '');
        const name = arrayDeclarationStatement.name.text;
        let type = this.typeManager.findOrNull(typeName);

        // Notify invalid type.
        if (this.isDisabledTypeName(typeName)) {
            arrayDeclarationStatement.typeToken.reportError(this.diagnostics, DiagnosticMessage.FEATURE_DISABLED_TYPE, typeName);
            type = MetaType.Error;
        } else if (!type) {
            arrayDeclarationStatement.typeToken.reportError(this.diagnostics, DiagnosticMessage.GENERIC_INVALID_TYPE, typeName);
        } else if (type !== MetaType.Error && type.options && !type.options.allowDeclaration) {
            arrayDeclarationStatement.typeToken.reportError(this.diagnostics, DiagnosticMessage.LOCAL_DECLARATION_INVALID_TYPE, type.representation);
        } else if (type !== MetaType.Error && type.options && !type.options.allowArray) {
            arrayDeclarationStatement.typeToken.reportError(this.diagnostics, DiagnosticMessage.LOCAL_ARRAY_INVALID_TYPE, type.representation);
        }

        if (type) {
            // Wrap in an array type when valid.
            type = new ArrayType(type);
        } else {
            // Use error type when the base type is invalid.
            type = MetaType.Error;
        }

        // Visit the initializer if it exists to resolve references in it.
        const initializer = arrayDeclarationStatement.initializer;
        initializer.typeHint = PrimitiveType.INT;
        this.visitNodeOrNull(initializer);
        this.checkTypeMatch(initializer, PrimitiveType.INT, initializer.type ?? MetaType.Error);

        // Attempt to insert the local variable into the symbol table and display error if failed to insert.
        const symbol = new LocalVariableSymbol(name, type);
        const inserted = this.table.insert(SymbolType.localVariable(), symbol);
        if (!inserted) {
            arrayDeclarationStatement.name.reportError(this.diagnostics, DiagnosticMessage.SCRIPT_LOCAL_REDECLARATION, name);
        }

        arrayDeclarationStatement.symbol = symbol;
    }

    override visitAssignmentStatement(assignmentStatement: AssignmentStatement): void {
        const vars = assignmentStatement.vars;

        // Visit the lhs to fetch the references.
        this.visitNodes(vars);

        // Store the lhs types to help with the type hinting.
        const leftTypes = vars.map(v => this.getSafeType(v));
        const rightTypes = this.typeHintExpressionList(leftTypes, assignmentStatement.expressions).map(t => t ?? MetaType.Error);

        // Convert types to [TupleType] if necessary for easy comparison.
        const leftType = TupleType.fromList(leftTypes);
        const rightType = TupleType.fromList(rightTypes);

        this.checkTypeMatch(assignmentStatement, leftType, rightType);

        // Prevent multi-assignment involving arrays.
        const firstArrayReference = vars.find(v => v instanceof LocalVariableExpression && v.isArray);
        if (vars.length > 1 && firstArrayReference) {
            firstArrayReference.reportError(this.diagnostics, DiagnosticMessage.ASSIGN_MULTI_ARRAY);
        }
    }

    override visitExpressionStatement(expressionStatement: ExpressionStatement): void {
        // Just visit the inside expression.
        const expression = expressionStatement.expression;
        this.visitNodeOrNull(expression);

        if (expression.type != null && expression.type !== MetaType.Error && !this.expressionHasSideEffects(expression)) {
            expressionStatement.reportWarning(this.diagnostics, DiagnosticMessage.EXPRESSION_STATEMENT_NO_SIDE_EFFECT);
        }
    }

    override visitEmptyStatement(emptyStatement: EmptyStatement): void {
        // NO-OP
    }

    override visitParenthesizedExpression(parenthesizedExpression: ParenthesizedExpression): void {
        const innerExpression = parenthesizedExpression.expression;

        // Relay the type hint to the inner expression and visit it.
        innerExpression.typeHint = parenthesizedExpression.typeHint;
        this.visitNodeOrNull(innerExpression);

        // Set the type to the type of what the expression evaluates to.
        parenthesizedExpression.type = innerExpression.type;
    }

    override visitConditionExpression(conditionExpression: ConditionExpression): void {
        const left = conditionExpression.left;
        const right = conditionExpression.right;
        const operator = conditionExpression.operator;

        // Check for validation based on if we're within 'calc' or 'condition'.
        const validOperation = this.checkBinaryConditionOperation(left, operator, right);

        // Early return if it isn't a valid operation.
        if (!validOperation) {
            conditionExpression.type = MetaType.Error;
            return;
        }

        // Conditions expect boolean.
        conditionExpression.type = PrimitiveType.BOOLEAN;
    }

    /**
     * Verified the binary expression is a valid condition operation.
     */
    private checkBinaryConditionOperation(left: Expression, operator: Token, right: Expression): boolean {
        const opText = operator.text;
        if (opText === '&' && this.features.logicalAnd === false) {
            operator.reportError(this.diagnostics, DiagnosticMessage.FEATURE_DISABLED_OPERATOR, opText);
            return false;
        }

        if ((opText === '<=' || opText === '>=') && this.features.relationalEquals === false) {
            operator.reportError(this.diagnostics, DiagnosticMessage.FEATURE_DISABLED_OPERATOR, opText);
            return false;
        }

        // Some operators expect a specific type on both sides, specify those type(s) here.
        let allowedTypes: Type[] | null;

        switch (opText) {
            case '&':
            case '|':
                allowedTypes = TypeChecking.ALLOWED_LOGICAL_TYPES;
                break;
            case '<':
            case '>':
            case '<=':
            case '>=':
                allowedTypes = TypeChecking.ALLOWED_RELATIONAL_TYPES;
                break;
            default:
                allowedTypes = null;
        }

        if (opText !== '&' && opText !== '|' && (this.isConditionExpression(left) || this.isConditionExpression(right))) {
            operator.reportError(this.diagnostics, DiagnosticMessage.CONDITION_NOT_VALID);
            return false;
        }

        this.visitHintedPair(left, right);

        // Ensure both types are set, otherwise report error and return false.
        if (left.type == null || right.type == null) {
            operator.reportError(this.diagnostics, DiagnosticMessage.BINOP_INVALID_TYPES, operator.text, left.type ? left.type.representation : '<null>', right.type ? right.type.representation : '<null>');
            return false;
        }

        // Verify the left and right type only return 1 type that is not 'unit'.
        if (left.type instanceof TupleType || right.type instanceof TupleType) {
            if (left.type instanceof TupleType) {
                left.reportError(this.diagnostics, DiagnosticMessage.BINOP_TUPLE_TYPE, 'Left', left.type.representation);
            }
            if (right.type instanceof TupleType) {
                right.reportError(this.diagnostics, DiagnosticMessage.BINOP_TUPLE_TYPE, 'Right', right.type.representation);
            }
            return false;
        } else if (left.type == MetaType.Unit || right.type == MetaType.Unit) {
            operator.reportError(this.diagnostics, DiagnosticMessage.BINOP_INVALID_TYPES, operator.text, left.type.representation, right.type.representation);
            return false;
        }

        // Handle operator specific required types, this applies to all except '!' and '='.
        if (allowedTypes != null) {
            if (!this.checkTypeMatchAny(left, allowedTypes, left.type) || !this.checkTypeMatchAny(right, allowedTypes, right.type)) {
                operator.reportError(this.diagnostics, DiagnosticMessage.BINOP_INVALID_TYPES, operator.text, left.type.representation, right.type.representation);
                return false;
            }
        }

        // Handle equality operator, which allows any type on either side as long as they match.
        if (!this.checkTypeMatch(left, left.type, right.type, false)) {
            operator.reportError(this.diagnostics, DiagnosticMessage.BINOP_INVALID_TYPES, operator.text, left.type.representation, right.type.representation);
            return false;
        } else if (left.type == PrimitiveType.STRING && right.type == PrimitiveType.STRING) {
            operator.reportError(this.diagnostics, DiagnosticMessage.BINOP_INVALID_TYPES, operator.text, left.type.representation, right.type.representation);
            return false;
        }

        // Other cases are true.
        return true;
    }

    private isConditionExpression(expression: Expression): boolean {
        if (expression instanceof ParenthesizedExpression) {
            return this.isConditionExpression(expression.expression);
        }

        return expression instanceof ConditionExpression;
    }

    override visitArithmeticExpression(arithmeticExpression: ArithmeticExpression): void {
        const left = arithmeticExpression.left;
        const right = arithmeticExpression.right;
        const operator = arithmeticExpression.operator;

        const hint = arithmeticExpression.typeHint;
        if (hint != null) {
            left.typeHint = hint;
            this.visitNodeOrNull(left);

            right.typeHint = hint;
            this.visitNodeOrNull(right);
        } else {
            this.visitHintedPair(left, right);
        }

        // Verify if both sides are 'int' or 'long' and are of the same type.
        if (
            left.type == null ||
            right.type == null ||
            !this.checkTypeMatchAny(left, TypeChecking.ALLOWED_ARITHMETIC_TYPES, left.type ?? MetaType.Error) ||
            !this.checkTypeMatchAny(left, TypeChecking.ALLOWED_ARITHMETIC_TYPES, right.type ?? MetaType.Error) ||
            !this.checkTypeMatch(left, left.type ?? MetaType.Error, right.type ?? MetaType.Error, false)
        ) {
            operator.reportError(this.diagnostics, DiagnosticMessage.BINOP_INVALID_TYPES, operator.text, left.type ? left.type.representation : '<null>', right.type ? right.type.representation : '<null>');
            arithmeticExpression.type = MetaType.Error;
            return;
        }

        arithmeticExpression.type = left.type;
    }

    private visitHintedPair(left: Expression, right: Expression): void {
        if (this.hasConcreteType(left) || !this.hasConcreteType(right)) {
            this.visitNodeOrNull(left);
            right.typeHint = left.type;
            this.visitNodeOrNull(right);
        } else {
            this.visitNodeOrNull(right);
            left.typeHint = right.type;
            this.visitNodeOrNull(left);
        }
    }

    private hasConcreteType(expression: Expression): boolean {
        if (
            expression instanceof CommandCallExpression ||
            expression instanceof ProcCallExpression ||
            expression instanceof ConditionExpression ||
            (expression instanceof ArithmeticExpression && (this.hasConcreteType(expression.left) || this.hasConcreteType(expression.right))) ||
            expression instanceof GameVariableExpression ||
            expression instanceof LocalVariableExpression ||
            expression instanceof JoinedStringExpression ||
            expression instanceof StringLiteral ||
            expression instanceof CharacterLiteral ||
            expression instanceof CoordLiteral
        ) {
            return true;
        }

        return expression instanceof ParenthesizedExpression && this.hasConcreteType(expression.expression);
    }

    override visitCalcExpression(calcExpression: CalcExpression): void {
        if (this.features.calc === false) {
            calcExpression.reportError(this.diagnostics, DiagnosticMessage.FEATURE_DISABLED_CALC);
            calcExpression.type = MetaType.Error;
            return;
        }

        const innerExpression = calcExpression.expression;

        // Hint to the expression that we expect an 'int'.
        innerExpression.typeHint = calcExpression.typeHint;
        this.visitNodeOrNull(innerExpression);

        // Verify type is an 'int'.
        if (innerExpression.type == null || !this.checkTypeMatchAny(innerExpression, TypeChecking.ALLOWED_ARITHMETIC_TYPES, innerExpression.type ?? MetaType.Error)) {
            innerExpression.reportError(this.diagnostics, DiagnosticMessage.ARITHMETIC_INVALID_TYPE, innerExpression.type ? innerExpression.type.representation : '<null>');
            calcExpression.type = MetaType.Error;
        } else {
            calcExpression.type = innerExpression.type;
        }
    }

    override visitCommandCallExpression(commandCallExpression: CommandCallExpression): void {
        const name = commandCallExpression.nameString;

        if (this.isDisabledCommandName(name)) {
            commandCallExpression.reportError(this.diagnostics, DiagnosticMessage.FEATURE_DISABLED_COMMAND, name);
            commandCallExpression.type = MetaType.Error;
            return;
        }

        // Attempt to call the dynamic command handlers type checker (if one exists).
        if (this.checkDynamicCommand(name, commandCallExpression)) {
            return;
        }

        // Check the command call.
        this.checkCallExpression(commandCallExpression, this.commandTrigger, DiagnosticMessage.COMMAND_REFERENCE_UNRESOLVED);
    }

    override visitProcCallExpression(procCallExpression: ProcCallExpression): void {
        if (this.features.procs === false) {
            procCallExpression.reportError(this.diagnostics, DiagnosticMessage.FEATURE_DISABLED_TRIGGER, 'proc');
            procCallExpression.type = MetaType.Error;
            return;
        }

        // Check the proc call.
        this.checkCallExpression(procCallExpression, this.procTrigger, DiagnosticMessage.PROC_REFERENCE_UNRESOLVED);
    }

    override visitJumpCallExpression(jumpCallExpression: JumpCallExpression): void {
        if (!this.labelTrigger) {
            jumpCallExpression.reportError(this.diagnostics, 'Jump expression not allowed.');
            return;
        }

        const currentScript = jumpCallExpression.findParentByType(Script);
        if (!currentScript) throw new Error('Parent script not found.');

        if (currentScript.triggerType === this.procTrigger) {
            jumpCallExpression.reportError(this.diagnostics, 'Unable to jump to labels from within a proc.');
            return;
        }

        // Check the jump call.
        this.checkCallExpression(jumpCallExpression, this.labelTrigger, DiagnosticMessage.JUMP_REFERENCE_UNRESOLVED);
    }

    /**
     * Runs the type checking for dynamic command if one exists with [name].
     */
    private checkDynamicCommand(name: string, expression: Expression): boolean {
        if (this.isDisabledCommandName(name)) {
            expression.reportError(this.diagnostics, DiagnosticMessage.FEATURE_DISABLED_COMMAND, name);
            expression.type = MetaType.Error;
            return true;
        }

        const dynamicCommand = this.dynamicCommands.get(name);
        if (!dynamicCommand) return false;

        (() => {
            // Invoke the custom command type checking
            const context = new TypeCheckingContext(this, this.typeManager, expression, this.diagnostics);
            dynamicCommand.typeCheck(context);

            // Verify tye type has been set.
            if (!expression.getNullableType()) {
                expression.reportError(this.diagnostics, DiagnosticMessage.CUSTOM_HANDLER_NOTYPE);
            }

            // If the symbol was not manually specified, attempt to look up a predefined one.
            const needsSymbol = (expression instanceof Identifier && !expression.reference) || (expression instanceof CallExpression && !expression.symbol);

            if (needsSymbol) {
                const symbol = this.rootTable.find(SymbolType.serverScript(this.commandTrigger), name);
                if (!symbol) {
                    expression.reportError(this.diagnostics, DiagnosticMessage.CUSTOM_HANDLER_NOSYMBOL);
                }

                if (expression instanceof Identifier) {
                    expression.reference = symbol;
                } else if (expression instanceof CallExpression) {
                    expression.symbol = symbol;
                }
            }
        })();

        return true;
    }

    /**
     * Handles looking up and type checking all call expressions.
     */
    private checkCallExpression(call: CallExpression, trigger: TriggerType, unresolvedSymbolMessage: string): void {
        // Lookup the symbol using the symbol type and name.
        const name = call.name.text;
        const symbolType = SymbolType.serverScript(trigger);
        const symbol = this.rootTable.find(symbolType, name) as ScriptSymbol | null;

        if (!symbol) {
            call.type = MetaType.Error;
            call.reportError(this.diagnostics, unresolvedSymbolMessage, name);
        } else {
            call.symbol = symbol;
            call.type = symbol.returns;
        }

        // Verify the arguments are all valid.
        this.typeCheckArguments(symbol, call, name);
    }

    override visitClientScriptExpression(clientScriptExpression: ClientScriptExpression): void {
        if (!this.clientscriptTrigger) {
            clientScriptExpression.reportError(this.diagnostics, DiagnosticMessage.TRIGGER_TYPE_NOT_FOUND, 'clientscript');
            return;
        }

        const typeHint = clientScriptExpression.typeHint;
        if (!(typeHint instanceof MetaType.Hook)) {
            throw new Error('Expected MetaType Hook');
        }

        // Lookup the symbol by name.
        const name = clientScriptExpression.name.text;
        const symbolType = SymbolType.clientScript(this.clientscriptTrigger);
        const symbol = this.rootTable.find(symbolType, name) as ClientScriptSymbol | null;

        // Verify the clientscript exists.
        if (!symbol) {
            clientScriptExpression.reportError(this.diagnostics, DiagnosticMessage.CLIENTSCRIPT_REFERENCE_UNRESOLVED, name);
            clientScriptExpression.type = MetaType.Error;
        } else {
            clientScriptExpression.symbol = symbol;
            clientScriptExpression.type = typeHint;
        }

        // Verify arguments are all valid.
        this.typeCheckArguments(symbol, clientScriptExpression, name);

        // Disallow transmit list when not expected.
        const transmitListType = typeHint.transmitListType;
        if (transmitListType == MetaType.Unit && clientScriptExpression.transmitList.length > 0) {
            clientScriptExpression.transmitList[0].reportError(this.diagnostics, DiagnosticMessage.HOOK_TRANSMIT_LIST_UNEXPECTED);
            clientScriptExpression.type = MetaType.Error;
            return;
        }

        for (const expr of clientScriptExpression.transmitList) {
            expr.typeHint = transmitListType;
            this.visitNodeOrNull(expr);
            this.checkTypeMatch(expr, transmitListType, expr.type ?? MetaType.Error);
        }
    }

    /**
     * Verifies that [callExpression] arguments match the parameter types from [symbol].
     */
    private typeCheckArguments(symbol: ScriptSymbol | null, callExpression: CallExpression, name: string): void {
        /**
         * Type check the parameters, use `unit` if there are no parameters.
         * We will display a special message if the parameter ends up having `unit`
         * as the type but arguments are supplied.
         *
         * If the symbol is null then that means we failed to look up the symbol,
         * therefore we should specify the parameter types as error, so we can continue
         * analysis on all the arguments without worrying about a type mismatch.
         */
        const parameterTypes = symbol?.parameters ?? MetaType.Error;
        const expectedTypes = parameterTypes instanceof TupleType ? [...parameterTypes.children] : [parameterTypes];

        const actualTypes = this.typeHintExpressionList(expectedTypes, callExpression.arguments);

        // Convert the type lists into a singular type, used for type checking.
        const expectedType = TupleType.fromList(expectedTypes);
        const actualType = TupleType.fromList(actualTypes);

        // Special case for the temporary state of using `unit` for no arguments.
        if (expectedType == MetaType.Unit && actualType != MetaType.Unit) {
            let errorMessage: string;

            if (callExpression instanceof CommandCallExpression) {
                errorMessage = DiagnosticMessage.COMMAND_NOARGS_EXPECTED;
            } else if (callExpression instanceof ProcCallExpression) {
                errorMessage = DiagnosticMessage.PROC_NOARGS_EXPECTED;
            } else if (callExpression instanceof JumpCallExpression) {
                errorMessage = DiagnosticMessage.JUMP_NOARGS_EXPECTED;
            } else if (callExpression instanceof ClientScriptExpression) {
                errorMessage = DiagnosticMessage.CLIENTSCRIPT_NOARGS_EXPECTED;
            } else {
                throw new Error(`Unexpected callExpression type: ${callExpression}`);
            }

            callExpression.reportError(this.diagnostics, errorMessage, name, actualType.representation);
            return;
        }

        // Do the actual type checking.
        this.checkTypeMatch(callExpression, expectedType, actualType);
    }

    /**
     * Type check the index value of expression if it is defined.
     */
    override visitLocalVariableExpression(localVariableExpression: LocalVariableExpression): void {
        if (this.features.procs === false) {
            localVariableExpression.reportError(this.diagnostics, DiagnosticMessage.FEATURE_DISABLED_LOCAL);
            localVariableExpression.type = MetaType.Error;
            return;
        }

        const name = localVariableExpression.name.text;
        const symbol = this.table.find(SymbolType.localVariable(), name) as LocalVariableSymbol | null;
        if (!symbol) {
            // Trying to reference a variable that isn't defined.
            localVariableExpression.reportError(this.diagnostics, DiagnosticMessage.LOCAL_REFERENCE_UNRESOLVED, name);
            localVariableExpression.type = MetaType.Error;
            return;
        }

        const symbolIsArray = symbol.type instanceof ArrayType;
        if (!symbolIsArray && localVariableExpression.isArray) {
            // Trying to reference non-array local variable and specifying an index.
            localVariableExpression.reportError(this.diagnostics, DiagnosticMessage.LOCAL_REFERENCE_NOT_ARRAY, name);
            localVariableExpression.type = MetaType.Error;
            return;
        }

        if (symbolIsArray && !localVariableExpression.isArray) {
            // Trying to reference array variable without specifying index in which to access.
            localVariableExpression.reportError(this.diagnostics, DiagnosticMessage.LOCAL_ARRAY_REFERENCE_NOINDEX, name);
            localVariableExpression.type = MetaType.Error;
            return;
        }

        const indexExpression = localVariableExpression.index;
        if (symbol.type instanceof ArrayType && indexExpression != null) {
            // Visit the index to set the type of any references.
            this.visitNodeOrNull(indexExpression);
            this.checkTypeMatch(indexExpression, PrimitiveType.INT, indexExpression.type ?? MetaType.Error);
        }

        localVariableExpression.reference = symbol;
        localVariableExpression.type = symbol.type instanceof ArrayType ? symbol.type.inner : symbol.type;
    }

    override visitGameVariableExpression(gameVariableExpression: GameVariableExpression): void {
        const name = gameVariableExpression.name.text;
        let symbol: BasicSymbol | null = null;
        for (const sym of this.rootTable.findAllIter<BasicSymbol>(name, BasicSymbol)) {
            if (sym.type instanceof GameVarType) {
                symbol = sym;
                break;
            }
        }

        if (!symbol || !(symbol.type instanceof GameVarType)) {
            gameVariableExpression.type = MetaType.Error;
            gameVariableExpression.reportError(this.diagnostics, DiagnosticMessage.GAME_REFERENCE_UNRESOLVED, name);
            return;
        }

        gameVariableExpression.reference = symbol;
        gameVariableExpression.type = symbol.type.inner;
    }

    override visitConstantVariableExpression(constantVariableExpression: ConstantVariableExpression): void {
        const name = constantVariableExpression.name.text;

        // Constants rely on having a type to parse the constant value for.
        const typeHint = constantVariableExpression.typeHint;
        if (!typeHint) {
            constantVariableExpression.reportError(this.diagnostics, DiagnosticMessage.CONSTANT_UNKNOWN_TYPE, name);
            constantVariableExpression.type = MetaType.Error;
            return;
        } else if (typeHint == MetaType.Error) {
            /**
             * Avoid attempting to parse the constant if it was type hinted to error.
             * This is safe because if the hint type is error that means an error happened
             * elsewhere so an error will have been reported.
             */
            constantVariableExpression.type = MetaType.Error;
            return;
        }

        // Lookup the constant.
        const symbol = this.rootTable.find(SymbolType.constant(), name) as ConstantSymbol;
        if (!symbol) {
            constantVariableExpression.reportError(this.diagnostics, DiagnosticMessage.CONSTANT_REFERENCE_UNRESOLVED, name);
            constantVariableExpression.type = MetaType.Error;
            return;
        }

        // Check if we're trying to evaluate a constant that is still being evaluated.
        if (this.constantsBeingEvaluated.has(symbol)) {
            // Create a stack string and append the symbol that was the start of the loop to it.
            let stack = Array.from(this.constantsBeingEvaluated)
                .map(it => `^${it.name}`)
                .join(' -> ');

            stack += ` -> ^${symbol.name}`;
            constantVariableExpression.reportError(this.diagnostics, DiagnosticMessage.CONSTANT_CYCLIC_REF, stack);
            constantVariableExpression.type = MetaType.Error;
            return;
        }

        // Add the symbol to the set of constants being evaluated.
        this.constantsBeingEvaluated.add(symbol);

        try {
            // Base the source information on the string literal.
            const { name, line, column } = constantVariableExpression.source;

            // Check if the expected type is a string type.
            const graphicType = this.typeManager.findOrNull('graphic');
            const stringExpected = typeHint == PrimitiveType.STRING || (graphicType != null && typeHint == graphicType);

            const parsedExpression: Expression | null = stringExpected
                ? new StringLiteral({ name, line: line - 1, column: column - 1, endLine: line - 1, endColumn: column }, symbol.value)
                : this.parseConstantExpression(symbol.value, constantVariableExpression.source);

            // Verify that the expression is parsed properly.
            if (!parsedExpression) {
                constantVariableExpression.reportError(this.diagnostics, DiagnosticMessage.CONSTANT_PARSE_ERROR, symbol.value, typeHint.representation);
                constantVariableExpression.type = MetaType.Error;
                return;
            }

            // Type hint the parsed expression to the expected type and then visit it.
            parsedExpression.typeHint = typeHint;
            this.visitNodeOrNull(parsedExpression);

            // Verify the constant evaluates to a constant expression (No macros!).
            if (!this.isConstantExpression(parsedExpression)) {
                constantVariableExpression.reportError(this.diagnostics, DiagnosticMessage.CONSTANT_NONCONSTANT, symbol.value);
                constantVariableExpression.type = MetaType.Error;
                return;
            }

            // Set the sub-expression to the parser expression and the type to the parsed expressions type.
            constantVariableExpression.subExpression = parsedExpression;
            constantVariableExpression.type = parsedExpression.type;
        } finally {
            // Remove the symbol from the set since it is no longer being evaluated.
            this.constantsBeingEvaluated.delete(symbol);
        }
    }

    private parseConstantExpression(value: string, source: { name: string; line: number; column: number }): Expression | null {
        let tree = this.constantExpressionCache.get(value);
        if (tree === undefined) {
            tree = this.parseConstantExpressionTree(value);
            this.constantExpressionCache.set(value, tree);
        }

        if (!tree) return null;

        return new AstBuilder(source.name, source.line - 1, source.column - 1).visit(tree) as Expression;
    }

    private parseConstantExpressionTree(value: string): ParserRuleContext | null {
        const stream = StringCharStream.fromString(value);
        const lexer = new RuneScriptLexer(stream);
        const tokens = new CommonTokenStream(lexer);
        const parser = new RuneScriptParser(tokens);

        lexer.removeErrorListeners();
        lexer.addErrorListener(TypeChecking.DISCARD_ERROR_LISTENER);
        parser.removeErrorListeners();
        parser.addErrorListener(TypeChecking.DISCARD_ERROR_LISTENER);

        const tree = parser.singleExpression();
        if (parser.numberOfSyntaxErrors > 0) {
            return null;
        }
        return tree;
    }

    override visitIntegerLiteral(integerLiteral: IntegerLiteral): void {
        const hint = integerLiteral.typeHint;

        if (hint == PrimitiveType.STRING) {
            integerLiteral.type = PrimitiveType.STRING;
            return;
        }

        if (hint == PrimitiveType.BOOLEAN && this.isBooleanCompatible(integerLiteral.value, integerLiteral.radix)) {
            integerLiteral.numberValue = Number(integerLiteral.value);
            integerLiteral.type = PrimitiveType.BOOLEAN;
            return;
        }

        if (hint != null && hint != MetaType.Error && hint != MetaType.Unit && !TypeChecking.LITERAL_TYPES.has(hint)) {
            integerLiteral.reference = this.resolveSymbol(integerLiteral, integerLiteral.value, hint);
            return;
        }

        const type = hint == PrimitiveType.LONG ? PrimitiveType.LONG : PrimitiveType.INT;
        const numericValue = this.parseNumericValue(integerLiteral.value, integerLiteral.radix, type);
        if (numericValue == null) {
            integerLiteral.reportError(this.diagnostics, DiagnosticMessage.INTEGER_VALUE_OUT_OF_RANGE, type.representation);
            integerLiteral.type = MetaType.Error;
            return;
        }

        integerLiteral.numberValue = numericValue;
        integerLiteral.type = type;
    }

    private isBooleanCompatible(value: string, radix: number): boolean {
        return radix == IntegerLiteral.RADIX_DECIMAL && (value == '0' || value == '1');
    }

    private parseNumericValue(value: string, radix: number, type: Type): number | bigint | null {
        try {
            const prefixedValue = radix == IntegerLiteral.RADIX_HEXADECIMAL ? `0x${value}` : radix == IntegerLiteral.RADIX_BINARY ? `0b${value}` : value;
            const parsed = BigInt(prefixedValue);

            if (type == PrimitiveType.INT) {
                const valid = radix == IntegerLiteral.RADIX_DECIMAL ? parsed >= -0x80000000n && parsed <= 0x7fffffffn : parsed >= 0n && parsed <= 0xffffffffn;
                return valid ? Number(BigInt.asIntN(32, parsed)) : null;
            }

            if (type == PrimitiveType.LONG) {
                const valid = radix == IntegerLiteral.RADIX_DECIMAL ? parsed >= -0x8000000000000000n && parsed <= 0x7fffffffffffffffn : parsed >= 0n && parsed <= 0xffffffffffffffffn;
                return valid ? BigInt.asIntN(64, parsed) : null;
            }

            throw new Error(`Unexpected type: ${type.representation}`);
        } catch {
            return null;
        }
    }

    override visitCoordLiteral(coordLiteral: CoordLiteral): void {
        coordLiteral.type = PrimitiveType.COORD;
    }

    override visitBooleanLiteral(booleanLiteral: BooleanLiteral): void {
        if (this.features.booleans === false) {
            booleanLiteral.reportError(this.diagnostics, DiagnosticMessage.FEATURE_DISABLED_BOOLEAN);
            booleanLiteral.type = MetaType.Error;
            return;
        }

        const hint = booleanLiteral.type;

        if (hint == PrimitiveType.STRING) {
            booleanLiteral.type = PrimitiveType.STRING;
        } else {
            booleanLiteral.type = PrimitiveType.BOOLEAN;
        }
    }

    override visitCharacterLiteral(characterLiteral: CharacterLiteral): void {
        characterLiteral.type = PrimitiveType.CHAR;
    }

    override visitNullLiteral(nullLiteral: NullLiteral): void {
        const hint = nullLiteral.typeHint;
        if (hint != null) {
            // Infer the type if the hint base type is an 'int' OR 'long'.
            nullLiteral.type = hint;
            return;
        }
        nullLiteral.type = MetaType.Error;
        nullLiteral.reportError(this.diagnostics, DiagnosticMessage.NULL_AMBIGUOUS);
    }

    override visitStringLiteral(stringLiteral: StringLiteral): void {
        const hint = stringLiteral.typeHint;

        /**
         * These ugly conditions are here to enable special cases.
         * 1) If the hint is a hook.
         * 2) If the hint is not a string, and not any of the other types
         *    representable by a literal expression. It should be possible to
         *    reference a symbol via quoting it, this enables the ability to reference
         *    a symbol without it being a valid identifier.
         */
        if (!hint || this.typeManager.check(hint, PrimitiveType.STRING)) {
            /**
             * Early check if string is assignable to hint.
             * This mostly exists for when the expected type is `any`, we just
             * treat it as a string.
             */
            stringLiteral.type = PrimitiveType.STRING;
        } else if (hint instanceof MetaType.Hook) {
            this.handleClientScriptExpression(stringLiteral, hint);
        } else if (!TypeChecking.LITERAL_TYPES.has(hint)) {
            stringLiteral.reference = this.resolveSymbol(stringLiteral, stringLiteral.value, hint);
        } else {
            stringLiteral.type = PrimitiveType.STRING;
        }
    }

    /**
     * Handles parsing and checking a [ClientScriptExpression] that is parsed from withing the [stringLiteral].
     *
     * This assigns the [StringLiteral.type] to [MetaType.Hook] and stores the [ClientScriptExpression]
     * as an attribute on [stringLiteral] for usage later.
     */
    private handleClientScriptExpression(stringLiteral: StringLiteral, typeHint: Type): void {
        // Base the source information on the string literal.
        const { name, line, column } = stringLiteral.source;

        // Invoke the parser to parse the text within the string.
        const errorListener = new ParserErrorListener(name, this.diagnostics, line - 1, column);
        const stream = StringCharStream.fromString(stringLiteral.value);
        stream.name = name;
        const clientScriptExpression = ScriptParser.invokeParser(stream, (parser: RuneScriptParser) => parser.clientScript(), errorListener, line - 1, column) as ClientScriptExpression | null;

        // Parser returns null if there was a parse error.
        if (!clientScriptExpression) {
            stringLiteral.type = MetaType.Error;
            return;
        }

        // Set typehint to the same as the argument.
        clientScriptExpression.typeHint = typeHint;
        this.visitNodeOrNull(clientScriptExpression);

        // Copy the type from the parsed expression.
        stringLiteral.subExpression = clientScriptExpression;
        stringLiteral.type = clientScriptExpression.type;
    }

    override visitJoinedStringExpression(joinedStringExpression: JoinedStringExpression): void {
        // Visit all parts.
        joinedStringExpression.parts.forEach(part => part.accept(this));

        // Set the resulting type.
        joinedStringExpression.type = PrimitiveType.STRING;
    }

    override visitJoinedStringPart(stringPart: StringPart): void {
        if (stringPart instanceof ExpressionStringPart) {
            // Type hint the inner expression.
            const expression = stringPart.expression;
            expression.typeHint = PrimitiveType.STRING;

            // Visit the inner expression.
            expression.accept(this);

            // Check that the type matches string.
            this.checkTypeMatch(expression, PrimitiveType.STRING, expression.type ?? MetaType.Error);
        }
    }

    override visitIdentifier(identifier: Identifier): void {
        const name = identifier.text;
        const hint = identifier.typeHint;

        // Attempt to call the dynamic command handler's type checker (if one exists).
        if (this.checkDynamicCommand(name, identifier)) {
            return;
        }

        // Error is reported inside 'resolveSymbol'.
        const symbol = this.resolveSymbol(identifier, name, hint ?? undefined, true);
        if (!symbol) return;

        if (symbol instanceof ScriptSymbol && symbol.trigger === this.commandTrigger && symbol.parameters !== MetaType.Unit) {
            identifier.reportError(this.diagnostics, DiagnosticMessage.GENERIC_TYPE_MISMATCH, '<unit>', symbol.parameters.representation);
        }

        if (symbol instanceof ScriptSymbol && symbol.trigger === this.commandTrigger && this.isDisabledCommandName(symbol.name)) {
            identifier.reportError(this.diagnostics, DiagnosticMessage.FEATURE_DISABLED_COMMAND, symbol.name);
            identifier.type = MetaType.Error;
            return;
        }

        identifier.reference = symbol;
    }

    private resolveSymbol(node: Expression, name: string, hint?: Type, allowToString: boolean = false): RuneScriptSymbol | null {
        // Look through the current scopes table for a symbol with the given name and type.
        let symbol: RuneScriptSymbol | null = null;
        let symbolType: Type | null = null;

        for (const temp of this.table.findAllIter<RuneScriptSymbol>(name)) {
            const tempType = this.symbolToType(temp);
            if (!tempType) continue;

            if (!hint && tempType instanceof MetaType.Script) {
                // If the hint is unknown it means we're somewhere that probably shouldn't
                // be referring to a script by only the name. This will not capture command
                // "scripts" since the symbolToType for commands returns the return value of
                // the command instead of being wrapped in MetaType.Script.
                continue;
            } else if (!hint || this.typeManager.check(hint, tempType)) {
                // Hint type matches (or is undefined), so we can stop looking.
                symbol = temp;
                symbolType = tempType;
                break;
            } else if (!symbol) {
                // Default the symbol to the first thing found just in case
                // no exact matches exist.
                symbol = temp;
                symbolType = tempType;
            }
        }

        if (allowToString && hint == PrimitiveType.STRING && this.allowStringConversion(symbol)) {
            // Treat the identifier as just a string.
            node.type = PrimitiveType.STRING;
            return null;
        } else if (!symbol) {
            // Unable to resolve the symbol.
            node.type = MetaType.Error;
            node.reportError(this.diagnostics, DiagnosticMessage.GENERIC_UNRESOLVED_SYMBOL, name);
            return null;
        }

        // Compiler error if the symbol type isn't defined here.
        if (!symbolType) {
            node.type = MetaType.Error;
            node.reportError(this.diagnostics, DiagnosticMessage.UNSUPPORTED_SYMBOLTYPE_TO_TYPE, symbol.constructor.name);
            return null;
        }

        node.type = symbolType;
        return symbol;
    }

    private expressionHasSideEffects(expression: Expression | null): boolean {
        if (!expression) {
            return false;
        }

        if (expression instanceof CommandCallExpression) {
            return this.commandHasSideEffects(expression.type);
        }

        if (
            expression instanceof ProcCallExpression ||
            expression instanceof JumpCallExpression ||
            expression instanceof ClientScriptExpression
        ) {
            return true;
        }

        if (expression instanceof Identifier) {
            const reference = expression.reference;
            if (reference instanceof ScriptSymbol && reference.trigger === this.commandTrigger) {
                return this.commandHasSideEffects(expression.type ?? reference.returns);
            }
            return false;
        }

        if (expression instanceof LocalVariableExpression) {
            return this.expressionHasSideEffects(expression.index);
        }

        if (expression instanceof ConstantVariableExpression) {
            return this.expressionHasSideEffects(expression.subExpression);
        }

        if (expression instanceof ParenthesizedExpression) {
            return this.expressionHasSideEffects(expression.expression);
        }

        if (expression instanceof CalcExpression) {
            return this.expressionHasSideEffects(expression.expression);
        }

        if (expression instanceof ArithmeticExpression || expression instanceof ConditionExpression) {
            return this.expressionHasSideEffects(expression.left) || this.expressionHasSideEffects(expression.right);
        }

        if (expression instanceof JoinedStringExpression) {
            for (const part of expression.parts) {
                if (part instanceof ExpressionStringPart && this.expressionHasSideEffects(part.expression)) {
                    return true;
                }
            }
            return false;
        }

        return false;
    }

    private commandHasSideEffects(type: Type | null | undefined): boolean {
        if (!type || type === MetaType.Error) {
            return true;
        }

        if (type === MetaType.Unit) {
            return true;
        }

        if (type instanceof TupleType) {
            return type.children.every(child => child === MetaType.Unit);
        }

        return false;
    }

    private allowStringConversion(symbol?: RuneScriptSymbol): boolean {
        return !(symbol instanceof ScriptSymbol && symbol.trigger == CommandTrigger);
    }

    /**
     * Attempts to figure out the return type of [symbol].
     *
     * If the symbol is not valid for direct identifier lookup then `null` is returned.
     */
    private symbolToType(symbol: RuneScriptSymbol): Type | null {
        if (symbol instanceof ScriptSymbol) {
            if (symbol.trigger === CommandTrigger) {
                // Only commands can be referenced by an identifier and return a value
                return symbol.returns;
            } else {
                // All other triggers get wrapped in a script type.
                return new MetaType.Script(symbol.trigger, symbol.parameters, symbol.returns);
            }
        } else if (symbol instanceof LocalVariableSymbol) {
            if (symbol.type instanceof ArrayType) {
                // Only local array variables are accessible by only their identifier.
                return symbol.type;
            } else {
                return null;
            }
        } else if (symbol instanceof BasicSymbol) {
            return symbol.type;
        } else if (symbol instanceof ConstantSymbol) {
            return null;
        }
        return null;
    }

    override visitToken(token: Token): void {
        // NO-OP
    }

    override visitNode(node: Node): void {
        const parent = node.parent;
        if (!parent) {
            node.reportInfo(this.diagnostics, `Unhandled node: ${node.constructor.name}.`);
        } else {
            node.reportInfo(this.diagnostics, `Unhandled node: ${node.constructor.name}. Parent: ${parent.constructor.name}.`);
        }
    }

    /**
     * Takes [expectedTypes] and iterates over [expressions] assigning each [Expression.typeHint]
     * a type from [expectedTypes]. All of the [expressions] types are then returned for comparison
     * at call site.
     *
     * This is only useful when the expected types are known ahead of time (e.g. assignments and calls).
     */
    private typeHintExpressionList(expectedTypes: Type[], expressions: Expression[]): Type[] {
        const actualTypes: Type[] = [];
        let typeCounter = 0;

        for (const expr of expressions) {
            // Set the type hint if we haven't exhausted the expected types.
            expr.typeHint = typeCounter < expectedTypes.length ? expectedTypes[typeCounter] : null;

            // Visit the expression (evaluates its type).
            expr.accept(this);

            // Add the evaluated type.
            actualTypes.push(this.getSafeType(expr));

            // Increment the counter for type hinting.
            if (expr.type instanceof TupleType) {
                typeCounter += expr.type.children.length;
            } else {
                typeCounter += 1;
            }
        }

        return actualTypes;
    }

    /**
     * Checks if the [expected] and [actual] match, including accepted casting.
     *
     * If the types passed in are a [TupleType] they will be compared using their flattened types.
     *
     * @see TypeManager.check
     */
    checkTypeMatch(node: Node, expected: Type, actual: Type, reportErrors = true): boolean {
        const expectedFlattened = expected instanceof TupleType ? expected.children : [expected];
        const actualFlattened = actual instanceof TupleType ? actual.children : [actual];

        let match = true;

        // If the expected type is an error, allow anything to prevent error propagation.
        if (expected === MetaType.Error) {
            match = true;
        } else if (expectedFlattened.length !== actualFlattened.length) {
            match = false;
        } else {
            for (let i = 0; i < expectedFlattened.length; i++) {
                match = match && this.typeManager.check(expectedFlattened[i], actualFlattened[i]);
            }
        }

        if (!match && reportErrors) {
            const actualRepresentation = actual === MetaType.Unit ? '<unit>' : actual.representation;
            node.reportError(this.diagnostics, DiagnosticMessage.GENERIC_TYPE_MISMATCH, actualRepresentation, expected.representation);
        }

        return match;
    }

    /**
     * Checks if the [actual] matches any of [expected], including accepted casting.
     *
     * If the types passed in are a [TupleType] they will be compared using their flattened types.
     *
     * @see TypeManager.check
     */
    private checkTypeMatchAny(node: Node, expected: Type[], actual: Type): boolean {
        for (const type of expected) {
            if (this.checkTypeMatch(node, type, actual, false)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Shortcut to [Node.accept] for nullable nodes.
     */
    public visitNodeOrNull(node: Node | null | undefined): void {
        if (!node) return;
        node.accept(this);
    }

    /**
     * Calls [Node.accept] on all nodes in a list.
     */
    private visitNodes(nodes: readonly Node[] | null | undefined): void {
        if (!nodes) return;
        for (const n of nodes) {
            this.visitNodeOrNull(n);
        }
    }

    /**
     * Returns the type of an expression, or MetaType.Error if missing/null.
     * Matches Kotlin's getTypeOrError().
     */
    private getSafeType(expr: Expression | null | undefined): Type {
        return expr && expr.type ? expr.type : MetaType.Error;
    }

    /**
     * Array of valid types allowed in logical conditional expressions.
     */
    private static readonly ALLOWED_LOGICAL_TYPES = [PrimitiveType.BOOLEAN];

    /**
     * Array of valid types allowed in relational conditional expressions.
     */
    private static readonly ALLOWED_RELATIONAL_TYPES = [PrimitiveType.INT, PrimitiveType.LONG];

    /**
     * Array of valid types allowed in arithmetic expressions.
     */
    private static readonly ALLOWED_ARITHMETIC_TYPES = [PrimitiveType.INT, PrimitiveType.LONG];

    /**
     * Set of types that have a literal representation.
     */
    private static readonly LITERAL_TYPES: ReadonlySet<Type> = new Set<Type>([PrimitiveType.INT, PrimitiveType.BOOLEAN, PrimitiveType.COORD, PrimitiveType.STRING, PrimitiveType.CHAR, PrimitiveType.LONG]);

    /**
     * A parser error listener that discards any syntax errors.
     */
    private static readonly DISCARD_ERROR_LISTENER: ANTLRErrorListener = {
        syntaxError<T>(recognizer: Recognizer<any> | undefined, offendingSymbol: any, line: number, charPositionInLine: number, msg: string, e: RecognitionException | undefined): void {
            // NO-OP
        },
        reportAmbiguity: function (recognizer: Parser, dfa: DFA, startIndex: number, stopIndex: number, exact: boolean, ambigAlts: BitSet | undefined, configs: ATNConfigSet): void {},
        reportAttemptingFullContext: function (recognizer: Parser, dfa: DFA, startIndex: number, stopIndex: number, conflictingAlts: BitSet | undefined, configs: ATNConfigSet): void {},
        reportContextSensitivity: function (recognizer: Parser, dfa: DFA, startIndex: number, stopIndex: number, prediction: number, configs: ATNConfigSet): void {}
    };
}
